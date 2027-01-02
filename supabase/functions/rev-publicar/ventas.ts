// supabase/functions/rev-publicar/ventas.ts
//
// Sección "Ventas" del portal de revendedores (19/11/2026): las ventas de ML registradas (rev_ordenes) con su publicación
// (MLA) y SKU, el estado de la orden y del envío leídos en vivo de Mercado Libre, y la etiqueta de envío en PDF.
//   - Revendedor: ve solo las suyas.
//   - Admin/dueño del panel: ve las de todos (y puede filtrar por revendedor). La etiqueta la imprime quien despacha.
// Las ventas de Tienda Nube (canal "tn", 2/1/2027) se leen de la tienda del revendedor y nunca ofrecen etiqueta.
// Solo LEE en Mercado Libre, con el acceso de cada revendedor. Pedir la etiqueta hace que ML la marque como impresa
// (pasa de "lista para imprimir" a "impresa"): es lo mismo que imprimirla desde Mercado Libre.

import { COLUMNAS_REVENDEDOR, ML_API, mlGet, type Revendedor, tokenValido, USER_AGENT } from "../_shared/rev_ml.ts";
import { supabase } from "./nucleo.ts";
import { etiquetaDisponible, periodo } from "./logic.ts";
import { leerPaginado } from "../_shared/paginar.ts";
import { leerVivoTN } from "./tn_vivo.ts";

/** soloVentas: equipo con el sistema «Revendedores: solo ventas» — ve todas las ventas y etiquetas, nada más. */
export interface Quien { rev: Revendedor | null; admin: boolean; soloVentas?: boolean }

const MAX_ORDENES_EN_VIVO = 150; // las más recientes del período se consultan en ML; las más viejas se muestran con lo guardado
const MAX_ETIQUETAS = 50;
const MAX_FILAS = 5000; // líneas de venta por consulta; la API entrega de a 1.000, se leen por páginas

interface FilaOrden {
  id: number; revendedor_id: number; ml_order_id: number; ml_item_id: string | null; sku: string; cantidad: number;
  precio_unitario: number | null; estado: string; despachada: boolean | null; reposicion: string | null; devolucion: unknown; creado_at: string;
  descontado_at: string | null; repuesto_at: string | null; detalle: string | null;
  canal: string | null; tn_numero: number | null; tn_store_id: number | null;
}
interface OrdenML { id: number; status?: string; date_created?: string; pack_id?: number | null; shipping?: { id?: number | null } | null; buyer?: { nickname?: string } | null }
interface FechaML { date?: string | null }
interface EnvioML {
  id: number; status?: string; substatus?: string | null; logistic_type?: string | null; tracking_number?: string | null;
  status_history?: { date_shipped?: string | null; date_delivered?: string | null } | null;
  shipping_option?: {
    estimated_handling_limit?: FechaML | null; estimated_delivery_time?: FechaML | null;
    estimated_delivery_final?: FechaML | null; estimated_delivery_limit?: FechaML | null;
  } | null;
}

/** Fechas del envío (14/12/2026): límite para despachar, cuándo salió, entrega estimada y cuándo se entregó. */
// `limiteSla` = expected_date de /shipments/{id}/sla: el límite para despachar (en despacho en agencia el envío no
// trae estimated_handling_limit; visto el 14/12/2026).
export function fechasEnvio(e: EnvioML | null | undefined, limiteSla: string | null = null) {
  const o = e?.shipping_option;
  return {
    despachar_antes: limiteSla ?? o?.estimated_handling_limit?.date ?? null,
    despachado: e?.status_history?.date_shipped ?? null,
    llega_estimado: o?.estimated_delivery_time?.date ?? o?.estimated_delivery_final?.date ?? null,
    llega_limite: o?.estimated_delivery_limit?.date ?? null,
    entregado: e?.status_history?.date_delivered ?? null,
  };
}


async function enLotes<T, R>(xs: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < xs.length; i += n) out.push(...await Promise.all(xs.slice(i, i + n).map(f)));
  return out;
}

async function revendedores(ids: number[]): Promise<Map<number, Revendedor>> {
  if (!ids.length) return new Map();
  const { data } = await supabase.from("rev_revendedores").select(COLUMNAS_REVENDEDOR).in("id", ids);
  return new Map(((data ?? []) as Revendedor[]).map((r) => [r.id, r]));
}

export async function listarVentas(q: Quien, b: Record<string, unknown>) {
  const per = periodo(b.desde, b.hasta);
  if (!per) throw new Error("El período no es válido (máximo un año, y la fecha de inicio antes que la de fin).");
  const consulta = (desde: number, hasta: number) => {
    const c = supabase.from("rev_ordenes")
      .select("id,revendedor_id,ml_order_id,ml_item_id,sku,cantidad,precio_unitario,estado,despachada,reposicion,devolucion,descontado_at,repuesto_at,detalle,creado_at,canal,tn_numero,tn_store_id")
      .gte("creado_at", `${per.desde}T00:00:00-03:00`).lte("creado_at", `${per.hasta}T23:59:59.999-03:00`)
      .order("creado_at", { ascending: false }).order("id").range(desde, hasta);
    if (!q.admin) return c.eq("revendedor_id", q.rev!.id);
    return b.revendedor_id ? c.eq("revendedor_id", Number(b.revendedor_id)) : c;
  };
  const filas = await leerPaginado<FilaOrden>(consulta, MAX_FILAS);

  const revs = await revendedores([...new Set(filas.map((f) => f.revendedor_id))]);
  // Para los botones de stock del admin: qué revendedores tienen descuento manual y si el sistema está en modo real.
  const idsRevs = [...new Set([...revs.keys(), ...(q.rev ? [q.rev.id] : [])])];
  const { data: dm, error: eDm } = await supabase.from("rev_revendedores").select("id,descuento_auto,sistema_mixto").in("id", idsRevs);
  if (eDm) throw new Error(eDm.message);
  // Sistema mixto: no se les ofrece imprimir etiquetas (las imprimen ellos desde Mercado Libre).
  const mixtos = new Set(((dm ?? []) as { id: number; sistema_mixto: boolean }[]).filter((r) => r.sistema_mixto).map((r) => r.id));
  const manual = new Set(((dm ?? []) as { id: number; descuento_auto: boolean }[]).filter((r) => r.descuento_auto === false).map((r) => r.id));
  const { data: cm } = await supabase.from("rev_config").select("valor").eq("clave", "modo").maybeSingle();
  const modoReal = cm?.valor === "real" || cm?.valor === "activo";
  const skus = [...new Set(filas.map((f) => f.sku))];
  const titulos = new Map<string, string>();
  for (let i = 0; i < skus.length; i += 200) {
    const { data: ti } = await supabase.from("rev_catalogo_info").select("sku,titulo").in("sku", skus.slice(i, i + 200));
    for (const t of (ti ?? []) as { sku: string; titulo: string }[]) titulos.set(t.sku, t.titulo);
  }

  // Una venta = una orden de ML o de Tienda Nube (puede tener varias líneas/SKU).
  const ordenes = new Map<number, { canal: "ml" | "tn"; tn_numero: number | null; tn_store_id: number | null; ml_order_id: number; revendedor_id: number; fecha: string; estado: string; despachada: boolean | null; reposicion: string | null; devolucion: unknown; descontado_at: string | null; repuesto_at: string | null; detalle: string | null; lineas: Record<string, unknown>[] }>();
  for (const f of filas) {
    if (!ordenes.has(f.ml_order_id)) ordenes.set(f.ml_order_id, { canal: f.canal === "tn" ? "tn" : "ml", tn_numero: f.tn_numero, tn_store_id: f.tn_store_id, ml_order_id: f.ml_order_id, revendedor_id: f.revendedor_id, fecha: f.creado_at, estado: f.estado, despachada: f.despachada, reposicion: f.reposicion, devolucion: f.devolucion, descontado_at: f.descontado_at, repuesto_at: f.repuesto_at, detalle: f.detalle, lineas: [] });
    ordenes.get(f.ml_order_id)!.lineas.push({ sku: f.sku, ml_item_id: f.ml_item_id, cantidad: f.cantidad, precio_unitario: f.precio_unitario, titulo: titulos.get(f.sku) ?? null });
  }

  // Estado en vivo en ML (orden + envío) de las más recientes, con el acceso de cada revendedor.
  const tokens = new Map<number, string | null>();
  const tokenDe = async (id: number) => {
    if (!tokens.has(id)) { const r = revs.get(id); tokens.set(id, r && r.estado === "activo" ? await tokenValido(supabase, r) : null); }
    return tokens.get(id);
  };
  const lista = [...ordenes.values()];
  const recientes = lista.slice(0, MAX_ORDENES_EN_VIVO);
  const vivoTN = await leerVivoTN(lista.filter((o) => o.canal === "tn").slice(0, MAX_ORDENES_EN_VIVO)); // cupo propio: son pocas
  const vivo = await enLotes(recientes, 8, async (o) => {
    if (o.canal === "tn") return null; // su número no existe en Mercado Libre
    const tok = await tokenDe(o.revendedor_id);
    if (!tok) return null;
    const ord = (await mlGet<OrdenML>(tok, `/orders/${o.ml_order_id}`)).body;
    const env = ord?.shipping?.id ? (await mlGet<EnvioML>(tok, `/shipments/${ord.shipping.id}`)).body : null;
    // Límite para despachar: solo de los que todavía no salieron.
    const sinSalir = env && ["pending", "handling", "ready_to_ship"].includes(env.status ?? "");
    const sla = sinSalir ? (await mlGet<{ expected_date?: string | null }>(tok, `/shipments/${env.id}/sla`)).body : null;
    return { ord, env, limite: sla?.expected_date ?? null };
  });

  return {
    ventas: lista.map((o, i) => {
      const v = vivo[i] ?? null;
      const base = {
        ...o,
        revendedor: revs.get(o.revendedor_id)?.nickname ?? null,
        descuento_manual: manual.has(o.revendedor_id),
        sistema_mixto: mixtos.has(o.revendedor_id),
      };
      if (o.canal === "tn") {
        const t = vivoTN.get(o.ml_order_id) ?? null;
        return { ...base, en_vivo: !!t, orden_ml: t?.orden ?? null, envio: t?.envio ?? null, etiqueta: false };
      }
      return {
        ...base,
        en_vivo: !!v,
        orden_ml: v?.ord ? { status: v.ord.status, pack_id: v.ord.pack_id ?? null, comprador: v.ord.buyer?.nickname ?? null } : null,
        envio: v?.env ? { id: v.env.id, status: v.env.status, substatus: v.env.substatus ?? null, logistic_type: v.env.logistic_type ?? null, tracking: v.env.tracking_number ?? null, fechas: fechasEnvio(v.env, v.limite) } : null,
        etiqueta: !mixtos.has(o.revendedor_id) && etiquetaDisponible(v?.env),
      };
    }),
    periodo: per,
    sin_etiquetas: !!q.rev && !q.admin && mixtos.has(q.rev.id),
    modo_real: modoReal,
    en_vivo_max: MAX_ORDENES_EN_VIVO,
    revendedores: q.admin ? [...revs.values()].map((r) => ({ id: r.id, nickname: r.nickname })) : null,
  };
}

/** PDF con las etiquetas de envío de las ventas elegidas (todas del mismo revendedor). */
export async function etiquetas(q: Quien, b: Record<string, unknown>): Promise<Response | { error: string; status?: number }> {
  const ids = Array.isArray(b.ordenes) ? [...new Set(b.ordenes.map(Number).filter(Number.isFinite))] : [];
  if (!ids.length) return { error: "Elegí al menos una venta." };
  if (ids.length > MAX_ETIQUETAS) return { error: `Son ${ids.length}; el máximo por vez es ${MAX_ETIQUETAS}.` };
  let consulta = supabase.from("rev_ordenes").select("ml_order_id,revendedor_id,canal").in("ml_order_id", ids);
  if (!q.admin) consulta = consulta.eq("revendedor_id", q.rev!.id);
  const { data } = await consulta;
  const delRev = new Set(((data ?? []) as { revendedor_id: number }[]).map((r) => r.revendedor_id));
  const encontradas = new Set(((data ?? []) as { ml_order_id: number }[]).map((r) => Number(r.ml_order_id)));
  if (ids.some((i) => !encontradas.has(i))) return { error: "Alguna de las ventas elegidas no es tuya o no está registrada.", status: 403 };
  if (((data ?? []) as { canal: string | null }[]).some((r) => r.canal === "tn")) return { error: "Las ventas de Tienda Nube no tienen etiqueta de Mercado Libre: se imprime desde la tienda.", status: 409 };
  if (delRev.size !== 1) return { error: "Elegí ventas de un solo revendedor por vez (cada cuenta de Mercado Libre imprime las suyas)." };
  const rev = (await revendedores([...delRev])).get([...delRev][0]) ?? null;
  const { data: mx, error: eMx } = await supabase.from("rev_revendedores").select("sistema_mixto").eq("id", [...delRev][0]).maybeSingle();
  if (eMx) throw new Error(eMx.message);
  if (mx?.sistema_mixto) return { error: "Esta cuenta está en Sistema mixto: las etiquetas se imprimen desde Mercado Libre.", status: 409 };
  if (!rev || rev.estado !== "activo") return { error: "La cuenta de Mercado Libre de ese revendedor no está conectada.", status: 409 };
  const tok = await tokenValido(supabase, rev);
  if (!tok) return { error: "La cuenta de Mercado Libre de ese revendedor se desconectó.", status: 409 };

  // El envío de cada venta se toma de la orden en ML (no de lo que manda el navegador).
  const envios = (await enLotes(ids, 8, async (id) => (await mlGet<OrdenML>(tok, `/orders/${id}`)).body?.shipping?.id ?? null))
    .filter((x): x is number => !!x);
  if (!envios.length) return { error: "Esas ventas no tienen envío de Mercado Envíos." };
  const unicos = [...new Set(envios)]; // un carrito comparte el envío
  const r = await fetch(`${ML_API}/shipment_labels?shipment_ids=${unicos.join(",")}&response_type=pdf`, {
    headers: { Authorization: `Bearer ${tok}`, "User-Agent": USER_AGENT },
  });
  if (!r.ok) {
    let motivo = "";
    try { const j = await r.json(); motivo = j.message || j.error || ""; } catch { /* sin cuerpo */ }
    console.error(`shipment_labels -> ${r.status} ${motivo}`);
    return { error: `Mercado Libre no entregó la etiqueta${motivo ? ": " + motivo : ""}. Solo se puede imprimir cuando el envío está listo para despachar.`, status: 409 };
  }
  return new Response(r.body, { status: 200, headers: { "Content-Type": "application/pdf" } });
}
