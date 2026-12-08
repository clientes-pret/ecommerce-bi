// cuotas-api — crea en Mercado Libre (Pret a Home) las publicaciones de las cuotas que le faltan a un producto
// (lista de reposicion/cuotas_ml_sync.py). La lógica y sus protecciones están en nucleo.ts.
//
// Quién: usuario del panel con el sistema Kits (se valida acá; la función no usa verify_jwt para poder contestar el
// preflight del navegador). Acceso a Mercado Libre: secret ARMADO_CREDENCIALES, igual que kits-api.
//
//   POST {accion: "revisar", up}                    → qué le falta y a qué precio, con lo de hoy (no escribe)
//   POST {accion: "publicar", up, opcion, precio}   → crea la publicación
//   POST {accion: "liberar", up, opcion}            → destraba una que quedó en duda
//   POST {accion: "ajustes", recargo_3, recargo_6, recargo_12, base}
// deno-lint-ignore-file no-explicit-any
import { tieneSistema } from "../_shared/acceso.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { ajustes, type Deps, liberar, Pedido, publicar, revisar } from "./nucleo.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const ML = "https://api.mercadolibre.com";

const servicio = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

function credenciales() {
  const c = JSON.parse(Deno.env.get("ARMADO_CREDENCIALES") ?? "{}")?.ml?.pret;
  if (!c?.user_id) throw new Error("Faltan las credenciales de Mercado Libre de Pret en la función.");
  // La clave de la app compartida con revendedores vive en su propio secret: si es la misma app, gana esa.
  const revId = Deno.env.get("ML_REV_CLIENT_ID") ?? "", revSecret = Deno.env.get("ML_REV_CLIENT_SECRET") ?? "";
  if (revId && revSecret && String(c.client_id) === revId) c.client_secret = revSecret;
  return c;
}

let guardado: { token: string; vence: number } | null = null;
async function token(): Promise<string> {
  if (guardado && guardado.vence > Date.now()) return guardado.token;
  const c = credenciales();
  if (c.refresh_token) {
    const r = await fetch(`${ML}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: String(c.client_id), client_secret: c.client_secret, refresh_token: c.refresh_token }),
    });
    if (r.ok) {
      const t = await r.json();
      guardado = { token: t.access_token, vence: Date.now() + (Number(t.expires_in) - 600) * 1000 };
      return guardado.token;
    }
    console.error(`No se pudo renovar el acceso a ML: ${r.status}`);
  }
  if (c.access_token) return c.access_token;
  throw new Error("Sin acceso a Mercado Libre.");
}

const datos = <T>({ data, error }: { data: T; error: { message: string } | null }): T => {
  if (error) throw new Error(error.message);
  return data;
};

const deps: Deps = {
  async ml(metodo, path, cuerpo) {
    const auth = { Authorization: `Bearer ${await token()}` };
    for (let intento = 0; ; intento++) {
      const r = await fetch(ML + path, {
        method: metodo,
        headers: cuerpo === undefined ? auth : { ...auth, "Content-Type": "application/json" },
        body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
        signal: AbortSignal.timeout(45000),
      });
      // Solo se reintentan lecturas: repetir un POST podría crear dos veces.
      if (metodo === "GET" && (r.status === 429 || r.status >= 500) && intento < 2) {
        await r.body?.cancel();
        await new Promise((ok) => setTimeout(ok, 1500 * (intento + 1)));
        continue;
      }
      return { status: r.status, body: await r.json().catch(() => null) };
    }
  },
  vendedor: () => Promise.resolve(String(credenciales().user_id)),
  producto: async (up) => datos<any>(await servicio.from("cuotas_ml").select("*").eq("up", up).maybeSingle()),
  config: async () => datos<any>(await servicio.from("cuotas_ml_config").select("*").eq("id", 1).single()),
  guardarConfig: async (campos) => datos<any>(await servicio.from("cuotas_ml_config").update(campos).eq("id", 1).select("*").single()),
  publicacion: async (up, opcion) => datos<any>(await servicio.from("cuotas_ml_publicaciones").select("*").eq("up", up).eq("opcion", opcion).maybeSingle()),
  async tomar(fila) {
    const { error } = await servicio.from("cuotas_ml_publicaciones").insert(fila);
    if (error && error.code !== "23505") throw new Error(error.message);
    return !error;
  },
  cambiar: async (up, opcion, campos) => datos<any>(await servicio.from("cuotas_ml_publicaciones").update(campos).eq("up", up).eq("opcion", opcion).select("*").single()),
  async soltar(up, opcion) {
    datos(await servicio.from("cuotas_ml_publicaciones").delete().eq("up", up).eq("opcion", opcion));
  },
  esperar: (ms) => new Promise((ok) => setTimeout(ok, ms)),
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);
  try {
    const auth = req.headers.get("authorization") ?? "";
    const jwt = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const { data: u } = jwt ? await servicio.auth.getUser(jwt) : { data: { user: null } };
    if (!u.user) return json({ error: "Tenés que volver a entrar." }, 401);
    const { data: perfil } = await servicio.from("cc_perfiles").select("nombre,rol,sistemas").eq("id", u.user.id).maybeSingle();
    if (!perfil || !tieneSistema(perfil, "kits")) return json({ error: "Tu usuario no puede publicar cuotas." }, 403);

    const body = await req.json();
    const quien = { nombre: perfil.nombre };
    if (body.accion === "revisar") {
      const { item: _, ...r } = await revisar(deps, body);
      return json(r);
    }
    if (body.accion === "publicar") return json(await publicar(deps, body, quien));
    if (body.accion === "liberar") return json(await liberar(deps, body));
    if (body.accion === "ajustes") return json(await ajustes(deps, body, quien));
    return json({ error: "Acción desconocida" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message, frenar: e instanceof Pedido ? e.frenar : true }, e instanceof Pedido ? 400 : 500);
  }
});
