// supabase/functions/rev-recibido/index.ts
//
// Trae "lo recibido de Mercado Libre" de cada venta de revendedor (rev_ordenes.recibido_ml): lo que MercadoPago le
// acredita al revendedor, ya sin los cargos de ML. Lo muestra «Mi cuenta». Pedido del usuario (3/12/2026).
//
// Solo LEE en Mercado Libre y MercadoPago, con el acceso de cada revendedor, y solo escribe esas dos columnas.
// La dispara la base cada 10 minutos. Toma las ventas sin dato, y vuelve a mirar cada 12 horas las de los últimos 45
// días (una devolución cambia lo recibido) y las que quedaron sin poder leerse.
//
// Seguridad: igual que rev-ordenes, la llamada lleva ?t=<token> y se valida contra la base (Vault).

import { createClient } from "jsr:@supabase/supabase-js@2";
import { COLUMNAS_REVENDEDOR, dormir, mlGet, type Revendedor, tokenValido, USER_AGENT } from "../_shared/rev_ml.ts";
import { netoDeOrden, type Pago, repartir } from "./logic.ts";

const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const MP = "https://api.mercadopago.com";
const MAX_ORDENES = 60;
const PRESUPUESTO_MS = 90_000;
const REVISAR_CADA_MS = 12 * 3600_000;
const DIAS_QUE_PUEDEN_CAMBIAR = 45;

interface Fila { id: number; revendedor_id: number; ml_order_id: number; cantidad: number; precio_unitario: number | null; recibido_ml: number | null }
interface Orden { total_amount?: number; payments?: { id: number; status?: string }[]; order_items?: { quantity?: number; unit_price?: number }[] }
interface PagoMP { transaction_amount?: number; transaction_details?: { net_received_amount?: number } }

async function leerPago(token: string, id: number): Promise<{ status: number; pago: Pago | null }> {
  for (let intento = 0; intento < 3; intento++) {
    const r = await fetch(`${MP}/v1/payments/${id}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "User-Agent": USER_AGENT } });
    if (r.status === 429 || r.status >= 500) {
      await dormir(1000 * (intento + 1));
      continue;
    }
    if (!r.ok) return { status: r.status, pago: null };
    const j = await r.json() as PagoMP;
    const neto = j.transaction_details?.net_received_amount;
    return { status: r.status, pago: neto == null ? null : { neto: Number(neto), monto: Number(j.transaction_amount ?? 0) } };
  }
  return { status: 0, pago: null };
}

async function procesar() {
  const t0 = Date.now();
  const revisar = new Date(t0 - REVISAR_CADA_MS).toISOString();
  const recientes = new Date(t0 - DIAS_QUE_PUEDEN_CAMBIAR * 86400_000).toISOString();
  const { data, error } = await supabase.from("rev_ordenes")
    .select("id,revendedor_id,ml_order_id,cantidad,precio_unitario,recibido_ml")
    .in("estado", ["sombra", "descontada"])
    .eq("canal", "ml") // las ventas de Tienda Nube no pasan por MercadoPago de la cuenta de ML (14/12/2026)
    .or(`recibido_ml_at.is.null,and(recibido_ml_at.lt."${revisar}",or(recibido_ml.is.null,creado_at.gt."${recientes}"))`)
    .order("recibido_ml_at", { ascending: true, nullsFirst: true }).order("id").limit(200);
  if (error) throw new Error(`rev_ordenes: ${error.message}`);
  const ordenes = new Map<number, number>(); // orden → revendedor
  for (const f of (data ?? []) as Fila[]) if (ordenes.size < MAX_ORDENES || ordenes.has(f.ml_order_id)) ordenes.set(f.ml_order_id, f.revendedor_id);
  const cuenta = { ordenes: 0, lineas_con_dato: 0, lineas_sin_dato: 0, sin_credencial: 0, respuestas_con_error: {} as Record<string, number> };
  if (!ordenes.size) return { ok: true, ...cuenta };

  const { data: revsData, error: eRevs } = await supabase.from("rev_revendedores").select(COLUMNAS_REVENDEDOR).in("estado", ["activo", "inactivo"]);
  if (eRevs) throw new Error(`rev_revendedores: ${eRevs.message}`);
  const revs = new Map(((revsData ?? []) as Revendedor[]).map((r) => [r.id, r]));
  const tokens = new Map<number, string | null>();
  const anotarError = (que: string, status: number) => cuenta.respuestas_con_error[`${que} ${status}`] = (cuenta.respuestas_con_error[`${que} ${status}`] ?? 0) + 1;

  for (const [orderId, revId] of ordenes) {
    if (Date.now() - t0 > PRESUPUESTO_MS) break;
    // Todas las líneas de la orden (no solo las que tocaba revisar), para repartir entre las mismas.
    const { data: lineas, error: eLin } = await supabase.from("rev_ordenes")
      .select("id,cantidad,precio_unitario,recibido_ml").eq("ml_order_id", orderId).in("estado", ["sombra", "descontada"]).order("id");
    if (eLin) throw new Error(`rev_ordenes: ${eLin.message}`);
    const filas = (lineas ?? []) as Fila[];
    let nuevos: { id: number; recibido: number | null }[] = filas.map((f) => ({ id: f.id, recibido: null }));
    try {
      const rev = revs.get(revId);
      if (rev && !tokens.has(revId)) tokens.set(revId, await tokenValido(supabase, rev));
      const token = tokens.get(revId);
      if (!token) cuenta.sin_credencial++;
      else {
        const r = await mlGet<Orden>(token, `/orders/${orderId}`);
        if (!r.body) anotarError("orden", r.status);
        else {
          const pagos = r.body.payments ?? [];
          const aprobados: Pago[] = [];
          let completo = true;
          for (const p of pagos.filter((x) => x.status === "approved")) {
            const l = await leerPago(token, p.id);
            if (l.pago) aprobados.push(l.pago);
            else {
              completo = false; // nunca se guarda un neto a medias
              anotarError("pago", l.status);
            }
          }
          const neto = completo ? netoDeOrden(Number(r.body.total_amount ?? 0), pagos.map((p) => p.status ?? ""), aprobados) : null;
          const productos = (r.body.order_items ?? []).reduce((s, i) => s + Number(i.quantity ?? 0) * Number(i.unit_price ?? 0), 0);
          if (neto != null) nuevos = repartir(neto, productos, filas);
        }
      }
    } catch (e) {
      console.error(`rev-recibido ${orderId}: ${e instanceof Error ? e.message : e}`);
    }
    cuenta.ordenes++;
    for (const n of nuevos) {
      // Si esta vez no se pudo leer, se conserva lo que ya había.
      const cambio = n.recibido == null ? { recibido_ml_at: new Date().toISOString() } : { recibido_ml: n.recibido, recibido_ml_at: new Date().toISOString() };
      const { error: eUp } = await supabase.from("rev_ordenes").update(cambio).eq("id", n.id);
      if (eUp) throw new Error(`rev_ordenes update: ${eUp.message}`);
      if (n.recibido == null) cuenta.lineas_sin_dato++;
      else cuenta.lineas_con_dato++;
    }
  }
  return { ok: true, ...cuenta, segundos: Math.round((Date.now() - t0) / 1000) };
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const { data: tokenOk, error: tokenError } = await supabase.rpc("rev_sync_token_valido", { p: url.searchParams.get("t") ?? "" });
  if (tokenError || tokenOk !== true) return new Response("No autorizado", { status: 401 });
  try {
    const resumen = await procesar();
    if ((resumen as { ordenes?: number }).ordenes) {
      await supabase.from("rev_sync_estado").upsert({ clave: "recibido_ml", ultimo_at: new Date().toISOString(), resultado: "ok", detalle: resumen }, { onConflict: "clave" });
    }
    return new Response(JSON.stringify(resumen), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    const mensaje = e instanceof Error ? e.message : String(e);
    console.error("rev-recibido:", mensaje);
    return new Response(JSON.stringify({ ok: false, error: mensaje }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
});
