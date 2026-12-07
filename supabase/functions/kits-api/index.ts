// kits-api — publica en Mercado Libre (Pret a Home) los kits propuestos por reposicion/kits_ml_sync.py.
//
// Quién: usuario del panel con rol admin o dueño (se valida acá; la función no usa verify_jwt para poder contestar el
// preflight del navegador). Acceso a Mercado Libre: secret ARMADO_CREDENCIALES (el del armado de pedidos; nunca llega
// al navegador). La lógica y sus protecciones están en nucleo.ts.
//
//   POST {accion: "revisar", id}                                    → precios y estado de hoy (no escribe)
//   POST {accion: "publicar", id, titulo, precio, suma_revisada}    → crea el kit (multipart con "foto" opcional)
//   POST {accion: "foto", id} + "foto" (multipart)                  → pone la imagen en un kit publicado
//   POST {accion: "descartar" | "restaurar" | "liberar", id}
// deno-lint-ignore-file no-explicit-any
import { tieneSistema } from "../_shared/acceso.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { type Deps, type Foto, marcar, Pedido, publicar, revisar, subirImagen } from "./nucleo.ts";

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

const respuesta = async (r: Response) => ({ status: r.status, body: await r.json().catch(() => null) });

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
      return respuesta(r);
    }
  },
  async subirFoto(foto) {
    const datos = new FormData();
    datos.append("file", new Blob([new Uint8Array(foto.bytes)], { type: foto.tipo }), foto.nombre);
    return respuesta(await fetch(`${ML}/pictures/items/upload`, { method: "POST", headers: { Authorization: `Bearer ${await token()}` }, body: datos, signal: AbortSignal.timeout(60000) }));
  },
  vendedor: () => Promise.resolve(String(credenciales().user_id)),
  async leer(id) {
    const { data, error } = await servicio.from("kits_ml").select("*").eq("id", id).maybeSingle();
    if (error) throw new Error(error.message);
    return data;
  },
  async cambiar(id, desde, campos) {
    const { data, error } = await servicio.from("kits_ml").update(campos).eq("id", id).in("estado", desde).select("*").maybeSingle();
    if (error) throw new Error(error.message);
    return data;
  },
};

async function entrada(req: Request): Promise<{ body: any; foto: Foto | null }> {
  if (!(req.headers.get("content-type") ?? "").startsWith("multipart/form-data")) return { body: await req.json(), foto: null };
  const datos = await req.formData();
  const archivo = datos.get("foto");
  const foto = archivo instanceof File ? { bytes: new Uint8Array(await archivo.arrayBuffer()), nombre: archivo.name, tipo: archivo.type } : null;
  return { body: JSON.parse(String(datos.get("datos") ?? "{}")), foto };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);
  try {
    const auth = req.headers.get("authorization") ?? "";
    const jwt = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const { data: u } = jwt ? await servicio.auth.getUser(jwt) : { data: { user: null } };
    if (!u.user) return json({ error: "Tenés que volver a entrar." }, 401);
    const { data: perfil } = await servicio.from("cc_perfiles").select("nombre,rol,sistemas").eq("id", u.user.id).maybeSingle();
    if (!perfil || !tieneSistema(perfil, "kits")) return json({ error: "Tu usuario no puede publicar kits." }, 403);

    const { body, foto } = await entrada(req);
    const quien = { nombre: perfil.nombre };
    if (body.accion === "revisar") return json(await revisar(deps, body));
    if (body.accion === "publicar") return json(await publicar(deps, body, foto, quien));
    if (body.accion === "foto") return json(await subirImagen(deps, body, foto));
    if (["descartar", "restaurar", "liberar"].includes(body.accion)) return json(await marcar(deps, body.accion, body, quien));
    return json({ error: "Acción desconocida" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message, frenar: e instanceof Pedido ? e.frenar : true }, e instanceof Pedido ? 400 : 500);
  }
});
