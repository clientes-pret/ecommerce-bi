// rev-ventas — ventas consolidadas de revendedores en modo SOLO LECTURA (reposicion/dashboard/revendedores/consolidado.html).
//
// Quién: dueño, admin, o alguien del equipo con el permiso "rev_ventas" (se da en Usuarios y accesos). Se revisa acá
// en cada pedido, contra el usuario como está ahora en la base; la función no usa verify_jwt para poder contestar el
// preflight del navegador.
//
// Devuelve solo lo que muestra la pantalla: nombre de cada cuenta, líneas de venta (12 meses, con lo que acreditó
// MercadoPago para «Recibido de ML» y «Ganancia del revendedor», 14/12/2026), pagos y títulos.
// Nada de datos de contacto, accesos, condiciones ni tokens, y no escribe nada.
// deno-lint-ignore-file no-explicit-any
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { puedeVer, soloRevendedores } from "./logic.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

function ok(r: { data: unknown; error: { message: string } | null }): any {
  if (r.error) throw new Error(r.error.message);
  return r.data;
}

async function autorizado(req: Request): Promise<boolean> {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer /i, "").trim();
  if (!token) return false;
  const { data, error } = await db.auth.getUser(token);
  if (error || !data.user) return false;
  const p = ok(await db.from("cc_perfiles").select("rol,sistemas").eq("id", data.user.id).maybeSingle()) as { rol: string; sistemas: string[] } | null;
  return puedeVer(p?.rol, data.user.app_metadata, p?.sistemas);
}

/** Paginado de a 1000 con orden fijo (sin orden se repiten y se pierden filas). */
async function leerTodo(tabla: string, columnas: string, filtro: (q: any) => any): Promise<any[]> {
  const out: any[] = [];
  for (let desde = 0;; desde += 1000) {
    const data = ok(await filtro(db.from(tabla).select(columnas)).order("id", { ascending: true }).range(desde, desde + 999)) as any[];
    out.push(...data);
    if (data.length < 1000) return out;
  }
}

async function resumen() {
  const [todos, propias, modo] = await Promise.all([
    db.from("rev_revendedores").select("id,ml_user_id,nickname,estado,sincroniza_stock,solo_publicaciones").order("nickname").then(ok),
    db.from("rev_config").select("valor").eq("clave", "cuentas_propias").maybeSingle().then(ok),
    db.from("rev_config").select("valor").eq("clave", "modo").maybeSingle().then(ok),
  ]) as [any[], any, any];
  const revs = soloRevendedores(todos, propias?.valor);
  const ids = revs.map((r) => r.id);
  const desde = new Date(Date.now() - 366 * 86400_000).toISOString();
  const [ventas, pagos] = ids.length
    ? await Promise.all([
      leerTodo("rev_ordenes", "id,revendedor_id,ml_order_id,sku,cantidad,precio_unitario,precio_mayorista,estado,creado_at,recibido_ml", (q) => q.in("revendedor_id", ids).gte("creado_at", desde)),
      leerTodo("rev_pagos", "id,revendedor_id,fecha,monto", (q) => q.in("revendedor_id", ids)),
    ])
    : [[], []];
  const skus = [...new Set(ventas.map((v) => v.sku))];
  const titulos: Record<string, string> = {};
  for (let i = 0; i < skus.length; i += 200) {
    for (const t of ok(await db.from("rev_catalogo_info").select("sku,titulo").in("sku", skus.slice(i, i + 200))) as any[]) titulos[t.sku] = t.titulo;
  }
  return {
    revendedores: revs.map(({ id, nickname, estado, sincroniza_stock, solo_publicaciones }) => ({ id, nickname, estado, sincroniza_stock, solo_publicaciones })),
    ventas, pagos, titulos,
    config: { modo: modo?.valor },
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método no permitido." }, 405);
  try {
    if (!(await autorizado(req))) return json({ error: "Tu usuario no tiene permiso para ver las ventas de revendedores." }, 403);
    return json(await resumen());
  } catch (e) {
    console.error(e);
    return json({ error: "No pude leer las ventas. Probá de nuevo en un momento." }, 500);
  }
});
