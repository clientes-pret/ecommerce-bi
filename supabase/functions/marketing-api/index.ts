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
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { aplicar, deshacer, type Deps, leerProducto, leerVariante, Pedido, revisar } from "./nucleo.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const URL_SB = Deno.env.get("SUPABASE_URL")!;
const servicio = createClient(URL_SB, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

function credenciales(): { store_id: string; token: string } {
  const c = JSON.parse(Deno.env.get("ARMADO_CREDENCIALES") ?? "{}")?.tn?.pret;
  const token = Deno.env.get("TN_PRET_TOKEN") || c?.access_token;
  if (!c?.store_id || !token) throw new Error("Faltan las credenciales de Tienda Nube de Pret en la función.");
  return { store_id: String(c.store_id), token };
}

const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));
let ultimaEscritura = 0;

async function tn(path: string, init: RequestInit = {}): Promise<Response> {
  const c = credenciales();
  for (let intento = 0; ; intento++) {
    const r = await fetch(`https://api.tiendanube.com/v1/${c.store_id}${path}`, {
      ...init,
      headers: { Authentication: `bearer ${c.token}`, "User-Agent": "MarketingPrecios (info@pretahome.com)", "Content-Type": "application/json" },
    });
    // Reintentar es seguro: pedir de nuevo el mismo precio no cambia el resultado.
    if ((r.status === 429 || r.status >= 500) && intento < 3) { await r.body?.cancel(); await espera(1500 * (intento + 1)); continue; }
    return r;
  }
}

function deps(usuario: any): Deps {
  const ok = <T>({ data, error }: { data: T; error: any }): T => { if (error) throw new Error(error.message); return data; };
  return {
    async productos(ids) {
      const out = [];
      for (let i = 0; i < ids.length; i += 100) {
        const r = await tn(`/products?ids=${ids.slice(i, i + 100).join(",")}&per_page=200`);
        if (r.status === 404) { await r.body?.cancel(); continue; }
        if (!r.ok) throw new Error(`Tienda Nube no respondió (${r.status}).`);
        out.push(...(await r.json()).map(leerProducto));
      }
      return out;
    },
    async escribir(productId, variantId, precio, promo) {
      const falta = 550 - (Date.now() - ultimaEscritura);
      if (falta > 0) await espera(falta);
      ultimaEscritura = Date.now();
      const r = await tn(`/products/${productId}/variants/${variantId}`, {
        method: "PUT",
        body: JSON.stringify({ price: precio.toFixed(2), promotional_price: promo === null ? null : promo.toFixed(2) }),
      });
      if (!r.ok) throw new Error(`Tienda Nube respondió ${r.status}: ${(await r.text()).slice(0, 160)}`);
      return leerVariante(await r.json());
    },
    estrategia: async (id) => ok(await servicio.from("mkt_estrategias").select("id,nombre,config").eq("id", id).maybeSingle()),
    comisiones: async () => ok(await usuario.rpc("mkt_comisiones")) as any,
    registrar: async (filas) => ok(await servicio.from("mkt_precio_cambios").insert(filas).select("id")) as any,
    marcar: async (id, campos) => { ok(await servicio.from("mkt_precio_cambios").update(campos).eq("id", id)); },
    cambiosDeLote: async (lote) => ok(await servicio.from("mkt_precio_cambios").select("*").eq("lote", lote).eq("estado", "aplicado").order("id")) as any,
    async reflejar(productId, precios, estrategiaId) {
      const p = ok(await servicio.from("mkt_producto").select("variantes").eq("product_id", productId).maybeSingle()) as any;
      if (p) {
        const variantes = p.variantes.map((v: any) => (precios.has(Number(v.id)) ? { ...v, ...precios.get(Number(v.id)) } : v));
        ok(await servicio.from("mkt_producto").update({ variantes }).eq("product_id", productId));
      }
      if (estrategiaId) ok(await servicio.from("mkt_estrategia_productos").upsert({ product_id: productId, estrategia_id: estrategiaId, asignado_at: new Date().toISOString() }, { onConflict: "product_id" }));
    },
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);
  try {
    const auth = req.headers.get("authorization") ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const { data: u } = token ? await servicio.auth.getUser(token) : { data: { user: null } };
    if (!u.user) return json({ error: "Tenés que volver a entrar." }, 401);
    const { data: perfil } = await servicio.from("cc_perfiles").select("nombre,rol").eq("id", u.user.id).maybeSingle();
    if (!perfil || !["marketing", "admin", "dueno"].includes(perfil.rol)) return json({ error: "Tu usuario no puede cambiar precios." }, 403);

    const usuario = createClient(URL_SB, Deno.env.get("SUPABASE_ANON_KEY")!, { auth: { persistSession: false }, global: { headers: { Authorization: auth } } });
    const body = await req.json();
    const quien = { id: u.user.id, nombre: perfil.nombre };
    if (body.accion === "revisar") return json(await revisar(deps(usuario), body));
    if (body.accion === "aplicar") return json(await aplicar(deps(usuario), body, quien));
    if (body.accion === "deshacer") return json(await deshacer(deps(usuario), body, quien));
    return json({ error: "Acción desconocida" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message }, e instanceof Pedido ? 400 : 500);
  }
});
