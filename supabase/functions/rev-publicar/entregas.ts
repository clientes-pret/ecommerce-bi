// «Entregas del día» (solo admin/dueño): los paquetes de los revendedores en Sistema mixto.
//   POST /admin/entregas          { dia? }                              → pendientes, juntar, y lo entregado ese día
//   POST /admin/entregas/marcar   { revendedor_id, ordenes, entregado } → marca o desmarca la entrega
// En Mercado Libre solo lee (estado de la orden y del envío). No mueve stock.
// Ventas de Tienda Nube (14/12/2026): mismas reglas; el estado se lee en vivo de la tienda del revendedor (solo lectura).

import { mlGet, COLUMNAS_REVENDEDOR, type Revendedor, tokenValido } from "../_shared/rev_ml.ts";
import { supabase } from "./nucleo.ts";
import { armarPaquetes, type EnVivo, type FilaEntrega, paraJuntar, vivoTN } from "./entregas_logic.ts";

const DIAS_PENDIENTES = 15;
const MAX_EN_VIVO = 300;
const TN_API = "https://api.tiendanube.com/2025-03";
const TN_USER_AGENT = "PretAHomeRevendedores (info@pretahome.com)";
const COLUMNAS = "canal,tn_numero,tn_store_id,revendedor_id,ml_order_id,sku,ml_item_id,cantidad,estado,creado_at,entregado_at,entregado_por,devolver_auto_at,recibido_estado,recibido_por";

const diaAR = (d: Date) => new Date(d.getTime() - 3 * 3600_000).toISOString().slice(0, 10);

async function mixtos(): Promise<Revendedor[]> {
  const { data, error } = await supabase.from("rev_revendedores").select(COLUMNAS_REVENDEDOR).eq("sistema_mixto", true).order("nickname");
  if (error) throw new Error(error.message);
  return (data ?? []) as Revendedor[];
}

async function leer(ids: number[], filtro: (q: any) => any): Promise<FilaEntrega[]> {
  const out: FilaEntrega[] = [];
  for (let desde = 0;; desde += 1000) {
    const { data, error } = await filtro(supabase.from("rev_ordenes").select(COLUMNAS).in("revendedor_id", ids)).order("id").range(desde, desde + 999);
    if (error) throw new Error(`rev_ordenes: ${error.message}`);
    out.push(...((data ?? []) as FilaEntrega[]));
    if (!data || data.length < 1000) return out;
  }
}

export async function entregas(b: Record<string, unknown>) {
  const hoy = diaAR(new Date());
  const dia = typeof b.dia === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.dia) ? b.dia : hoy;
  const revs = await mixtos();
  const lista = revs.map((r) => ({ id: r.id, nickname: r.nickname }));
  if (!revs.length) return { hoy, dia, revendedores: lista, paquetes: [], juntar: [], entregados: [], por_recuperar: [], titulos: {}, sin_leer: 0 };
  const ids = revs.map((r) => r.id);
  const [sinEntregar, delDia, aRecuperar] = await Promise.all([
    leer(ids, (q) => q.is("entregado_at", null).neq("estado", "cancelada").gte("creado_at", new Date(Date.now() - DIAS_PENDIENTES * 86400_000).toISOString())),
    leer(ids, (q) => q.gte("entregado_at", `${dia}T00:00:00-03:00`).lte("entregado_at", `${dia}T23:59:59.999-03:00`)),
    // Canceladas que ya se le habían entregado y todavía no volvieron.
    leer(ids, (q) => q.eq("estado", "cancelada").not("entregado_at", "is", null).is("recibido_at", null)),
  ]);
  const todas = [...sinEntregar, ...delDia, ...aRecuperar];

  const porId = new Map(revs.map((r) => [r.id, r]));
  const tokens = new Map<number, string | null>();
  for (const id of new Set(todas.map((f) => f.revendedor_id))) {
    const r = porId.get(id)!;
    tokens.set(id, r.estado === "activo" || r.estado === "inactivo" ? await tokenValido(supabase, r) : null);
  }
  // Primero lo que falta entregar (las más nuevas antes); lo ya entregado se consulta para mostrar el mismo número.
  const nuevas = (xs: FilaEntrega[]) => [...xs].sort((a, b) => b.creado_at.localeCompare(a.creado_at));
  const ordenes = [...new Map([...nuevas(sinEntregar), ...nuevas(delDia), ...nuevas(aRecuperar)].map((f) => [f.ml_order_id, f.revendedor_id]))];
  const vivo = new Map<number, EnVivo>();
  // Tienda Nube: se lee cada orden con el acceso de la tienda del revendedor.
  const filasTN = [...new Map(todas.filter((f) => f.canal === "tn").map((f) => [f.ml_order_id, f])).values()].slice(0, MAX_EN_VIVO);
  const tiendasTN = new Map<number, string>();
  const storeIds = [...new Set(filasTN.map((f) => Number(f.tn_store_id)).filter(Boolean))];
  if (storeIds.length) {
    const { data } = await supabase.from("rev_tn_tiendas").select("store_id,token").in("store_id", storeIds).eq("estado", "activa");
    for (const t of (data ?? []) as { store_id: number; token: string }[]) tiendasTN.set(Number(t.store_id), t.token);
  }
  for (let i = 0; i < filasTN.length; i += 8) {
    await Promise.all(filasTN.slice(i, i + 8).map(async (f) => {
      const tok = tiendasTN.get(Number(f.tn_store_id));
      if (!tok) return;
      try {
        const r = await fetch(`${TN_API}/${f.tn_store_id}/orders/${f.ml_order_id}?fields=status,shipping_status,shipping_option,shipping_tracking_number,customer`, {
          headers: { Authentication: `bearer ${tok}`, "User-Agent": TN_USER_AGENT },
        });
        if (r.ok) { const v = vivoTN(await r.json()); if (v) vivo.set(f.ml_order_id, v); }
        else await r.body?.cancel();
      } catch { /* queda «no pude leerla» */ }
    }));
  }
  const consultar = ordenes.filter(([orden]) => !todas.some((f) => f.ml_order_id === orden && f.canal === "tn")).slice(0, MAX_EN_VIVO);
  for (let i = 0; i < consultar.length; i += 8) {
    await Promise.all(consultar.slice(i, i + 8).map(async ([orden, rev]) => {
      const tok = tokens.get(rev);
      if (!tok) return;
      const o = (await mlGet<{ status?: string; pack_id?: number | null; shipping?: { id?: number | null } | null; buyer?: { nickname?: string } | null }>(tok, `/orders/${orden}`)).body;
      if (!o) return;
      const e = o.shipping?.id ? (await mlGet<{ status?: string; substatus?: string | null; logistic_type?: string | null; tracking_number?: string | null }>(tok, `/shipments/${o.shipping.id}`)).body : null;
      vivo.set(orden, {
        orden: { status: o.status, pack_id: o.pack_id ?? null, comprador: o.buyer?.nickname ?? null },
        envio: e ? { status: e.status, substatus: e.substatus ?? null, logistic_type: e.logistic_type ?? null, tracking: e.tracking_number ?? null } : null,
        envio_leido: !o.shipping?.id || !!e,
      });
    }));
  }

  const paquetes = armarPaquetes(sinEntregar, vivo);
  const entregados = armarPaquetes(delDia, vivo);
  const porRecuperar = armarPaquetes(aRecuperar, vivo);
  const skus = [...new Set(todas.map((f) => f.sku))];
  const titulos: Record<string, string> = {};
  for (let i = 0; i < skus.length; i += 200) {
    const { data } = await supabase.from("rev_catalogo_info").select("sku,titulo").in("sku", skus.slice(i, i + 200));
    for (const t of (data ?? []) as { sku: string; titulo: string }[]) titulos[t.sku] = t.titulo;
  }
  return { hoy, dia, dias: DIAS_PENDIENTES, revendedores: lista, paquetes, juntar: paraJuntar(paquetes), entregados, por_recuperar: porRecuperar, titulos, sin_leer: paquetes.filter((p) => !p.en_vivo).length };
}

export async function marcarEntrega(b: Record<string, unknown>, por: string) {
  const rev = Number(b.revendedor_id);
  const ordenes = Array.isArray(b.ordenes) ? [...new Set(b.ordenes.map(Number).filter(Number.isFinite))] : [];
  if (!ordenes.length || ordenes.length > 500) throw new Error("Elegí qué paquetes marcar.");
  if (!(await mixtos()).some((r) => r.id === rev)) throw new Error("Ese revendedor no está en Sistema mixto.");
  const ahora = new Date().toISOString();
  const base = (c: Record<string, unknown>) => supabase.from("rev_ordenes").update({ ...c, actualizado_at: ahora }).eq("revendedor_id", rev).in("ml_order_id", ordenes);
  // Una venta cancelada no se marca ni se desmarca: su stock ya tiene un camino (devolución).
  const q = b.entregado === false
    ? base({ entregado_at: null, entregado_por: null }).not("entregado_at", "is", null)
    : base({ entregado_at: ahora, entregado_por: por.slice(0, 120) || null }).is("entregado_at", null);
  const { data, error } = await q.neq("estado", "cancelada").select("id");
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error(b.entregado === false ? "No se puede desmarcar: la venta está cancelada." : "No había nada para marcar: la venta se canceló o ya estaba entregada.");
  return { ok: true, lineas: data.length };
}
