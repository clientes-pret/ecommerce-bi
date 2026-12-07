// marketing-api — cambia precios en la Tienda Nube de Pret a Home desde la plataforma de Marketing.
//
// Quién: usuario del panel con rol marketing, admin o dueño (se valida acá; la función no usa verify_jwt para poder
// contestar el preflight del navegador). Token de la tienda: secrets ARMADO_CREDENCIALES / TN_PRET_TOKEN (ya cargados
// para el armado de pedidos; nunca llegan al navegador). La lógica y sus protecciones están en nucleo.ts.
//
//   POST {accion: "revisar",  estrategia_id, productos: [{product_id, color}]}        → qué cambiaría (no escribe)
//   POST {accion: "aplicar",  estrategia_id, lote, cambios: [...]}                    → cambia los precios confirmados
//   POST {accion: "deshacer", lote}                                                   → vuelve atrás ese cambio
//
// precios-calc.js es copia de reposicion/dashboard/marketing/precios-calc.js (nucleo_test.ts controla que sean iguales).
// deno-lint-ignore-file no-explicit-any
import { tieneSistema } from "../_shared/acceso.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { aplicar, deshacer, Pedido, revisar } from "./nucleo.ts";
import { deps } from "./tienda.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const URL_SB = Deno.env.get("SUPABASE_URL")!;
const servicio = createClient(URL_SB, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);
  try {
    const auth = req.headers.get("authorization") ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const { data: u } = token ? await servicio.auth.getUser(token) : { data: { user: null } };
    if (!u.user) return json({ error: "Tenés que volver a entrar." }, 401);
    const { data: perfil } = await servicio.from("cc_perfiles").select("nombre,rol,sistemas").eq("id", u.user.id).maybeSingle();
    if (!perfil || !tieneSistema(perfil, "marketing")) return json({ error: "Tu usuario no puede cambiar precios." }, 403);

    const usuario = createClient(URL_SB, Deno.env.get("SUPABASE_ANON_KEY")!, { auth: { persistSession: false }, global: { headers: { Authorization: auth } } });
    const body = await req.json();
    const quien = { id: u.user.id, nombre: perfil.nombre };
    if (body.accion === "revisar") return json(await revisar(deps(servicio, usuario), body));
    if (body.accion === "aplicar") return json(await aplicar(deps(servicio, usuario), body, quien));
    if (body.accion === "deshacer") return json(await deshacer(deps(servicio, usuario), body, quien));
    return json({ error: "Acción desconocida" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message }, e instanceof Pedido ? 400 : 500);
  }
});
