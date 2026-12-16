// Sección «Promociones» de revendedores: reglas puras (sin red ni base), con tests en promos_test.ts.
// Qué precio usa cada promoción de Mercado Libre, cuánto pone ML del descuento, cuándo el automático entra o sale y con
// qué stock entra a una oferta relámpago. El cuerpo para participar sale del sistema de precios de Pret
// (~/Downloads/Pricing/precios_ml_core.py:unirse_promocion), que ya lo usó con éxito contra ML.

/** En prueba: solo estos revendedores (más el administrador). Vaciar para abrirla a todos (y REV_PROMOS_PRUEBA en
 *  revendedores/app.js). La revisión de fondo además solo corre para quien tiene fila en rev_promo_config. */
export const REV_PROMOS_PRUEBA = [4, 7, 14, 17]; // 4 Florinda, 7 Casapinar, 14 Pinarhome (14/12/2026), 17 Kabritienda (15/12/2026)
export const puedeVerPromos = (admin: boolean, revId: unknown) => admin || REV_PROMOS_PRUEBA.length === 0 || REV_PROMOS_PRUEBA.includes(Number(revId));

export const REVISAR_PROMOS_HORAS = 6;

/** Promoción tal como la devuelve GET /seller-promotions/items/{id}?app_version=v2 (solo lo que usamos). */
export interface PromoML {
  id?: string | null;
  type: string;
  status?: string | { id?: string } | null;
  name?: string | null;
  start_date?: string | null;
  finish_date?: string | null;
  price?: number | null;
  original_price?: number | null;
  suggested_discounted_price?: number | null;
  min_discounted_price?: number | null;
  max_discounted_price?: number | null;
  meli_percentage?: number | null;
  seller_percentage?: number | null;
  offer_id?: string | null;
  ref_id?: string | null;
  stock?: { min?: number | null; max?: number | null } | null;
}

export const estadoDe = (p: PromoML): string | null => typeof p.status === "object" && p.status ? p.status.id ?? null : (p.status as string | null) ?? null;
export const participa = (estado: string | null) => estado === "started" || estado === "pending";

/** Las que se pueden sumar desde acá (las demás se muestran, pero solo se maneja la salida). */
export const SE_PUEDE_ENTRAR = new Set(["DEAL", "MARKETPLACE_CAMPAIGN", "LIGHTNING", "DOD", "SMART", "PRICE_MATCHING", "UNHEALTHY_STOCK", "PRE_NEGOTIATED"]);
/** PRICE_DISCOUNT es el descuento propio del vendedor (no es una oferta de ML); SELLER_CAMPAIGN y los cupones los arma
 *  el propio vendedor. No se listan como disponibles. */
export const NO_LISTAR_DISPONIBLES = new Set(["PRICE_DISCOUNT", "SELLER_CAMPAIGN", "SELLER_COUPON_CAMPAIGN", "VOLUME"]);
export const conStock = (tipo: string) => tipo === "LIGHTNING" || tipo === "DOD";

export const claveDe = (p: PromoML) => `${p.type}|${p.id ?? ""}|${p.offer_id ?? p.ref_id ?? ""}`;

const PRIORIDAD = (e: string | null) => (e === "started" ? 3 : e === "pending" ? 2 : e === "candidate" ? 1 : 0);
/** ML devuelve varias relámpago "candidate" casi iguales para la misma publicación (mismo horario, distinto ref_id) y solo
 *  una se puede aceptar: queda la de mejor estado (bug real del sistema de Pret, 5/9/2026: 307 rechazos por duplicado). */
export function deduplicar(promos: PromoML[]): PromoML[] {
  const out: PromoML[] = [];
  for (const tipo of ["LIGHTNING", "DOD"]) {
    const de = promos.filter((p) => p.type === tipo);
    if (de.length) out.push(de.reduce((a, b) => (PRIORIDAD(estadoDe(b)) > PRIORIDAD(estadoDe(a)) ? b : a)));
  }
  return [...promos.filter((p) => p.type !== "LIGHTNING" && p.type !== "DOD"), ...out];
}

/** Precio que pagaría el comprador. Si ya participa, el de la promoción. Si deja elegir un rango, el más alto (el que
 *  menos descuenta: más margen). Un "descuento" que termina más caro que el precio de hoy no es real (ML a veces manda un
 *  valor viejo: bug del 19/9/2026 en Pret) y se descarta. */
export function precioDe(p: PromoML, precioHoy: number): number | null {
  const e = estadoDe(p);
  let precio: number | null | undefined;
  if (participa(e) && p.price) precio = p.price;
  else if (p.max_discounted_price && p.max_discounted_price > 0) precio = p.max_discounted_price;
  else precio = p.suggested_discounted_price || p.price || null;
  if (!precio || !(precio > 0)) return null;
  if (precioHoy > 0 && precio > precioHoy * 1.01) return null;
  return Math.round(precio * 100) / 100;
}

/** Lo que pone Mercado Libre del descuento en las campañas co-fondeadas (meli_percentage, sobre el precio original). */
export function aporteML(p: PromoML, precioHoy: number): number {
  const pct = Number(p.meli_percentage ?? 0);
  if (!(pct > 0)) return 0;
  const original = Number(p.original_price || precioHoy);
  return Math.round(original * pct) / 100;
}

export interface Config { margen_min: number; auto: boolean; relampago: "manual" | "minimo" | "fijo" | "maximo"; relampago_fijo: number | null }

export interface FilaPromo { clave: string; tipo: string; estado: string | null; margen_pct: number | null; fin: string | null }
export interface UltimaAccion { accion: "entrar" | "salir"; por: string; ok: boolean }

/** Qué hace el automático con una promoción. Nunca pisa lo que hizo una persona: si la última acción sobre esa promoción
 *  fue a mano, la deja como está. Sin margen calculado no hace nada. */
export function decidir(f: FilaPromo, cfg: Config, ultima: UltimaAccion | null): "entrar" | "salir" | null {
  if (!cfg.auto || f.margen_pct == null) return null;
  if (ultima && ultima.ok && ultima.por !== POR_AUTO) return null;
  if (f.fin && Date.parse(f.fin) < Date.now()) return null;
  const cumple = f.margen_pct >= cfg.margen_min;
  if (participa(f.estado)) return cumple ? null : "salir";
  if (f.estado !== "candidate" || !cumple || !SE_PUEDE_ENTRAR.has(f.tipo)) return null;
  if (conStock(f.tipo) && cfg.relampago === "manual") return null;
  // Si ya intentó entrar y ML lo rechazó, no insiste en cada vuelta.
  if (ultima && !ultima.ok && ultima.por === POR_AUTO && ultima.accion === "entrar") return null;
  return "entrar";
}
export const POR_AUTO = "automático";

/** Stock con el que entra a una relámpago. ML pide un número entre stock.min y stock.max (a veces no los informa: los
 *  revela al rechazar, ver rangoDeError). Nunca más de lo que tiene la publicación. */
export function stockRelampago(modo: Config["relampago"], fijo: number | null, min: number | null, max: number | null, disponible: number | null): number | null {
  const piso = min != null ? min : 1, techo = Math.min(max ?? Infinity, disponible ?? Infinity);
  let n: number;
  if (modo === "maximo") n = Number.isFinite(techo) ? techo : (fijo ?? 10);
  else if (modo === "fijo") n = fijo ?? 10;
  else n = min != null ? min : 6;
  n = Math.max(n, piso);
  if (Number.isFinite(techo)) n = Math.min(n, techo);
  return n > 0 ? Math.floor(n) : null;
}

/** "Stock must be greater than 5 and less than 40" → {min: 6, max: 39}. */
export function rangoDeError(mensaje: string): { min: number; max: number } | null {
  const m = /greater than (\d+) and less than (\d+)/i.exec(mensaje);
  return m ? { min: Number(m[1]) + 1, max: Number(m[2]) - 1 } : null;
}

/** Campañas con precio aparte para compradores con nivel alto de Mercado Puntos (`top_deal_price`). */
export const CON_LEALTAD = new Set(["DEAL", "MARKETPLACE_CAMPAIGN"]);
/** ML exige que ese precio sea al menos 3 % más bajo que el de la promoción (LOYALTY_PRICE_DIFF_TOO_LOW, 11/12/2026);
 *  nunca por debajo del mínimo que acepta la campaña. */
export function precioLealtad(tipo: string, precio: number | null, minimo: number | null): number | null {
  if (!CON_LEALTAD.has(tipo) || !precio) return null;
  return Math.max(Math.floor(precio * 0.97), Math.ceil(minimo ?? 0));
}

/** Cuerpo de POST /seller-promotions/items/{id}?app_version=v2 según el tipo. */
export function cuerpoEntrar(p: { tipo: string; promotion_id: string | null; offer_id: string | null; precio_min?: number | null }, precio: number | null, stock: number | null): Record<string, unknown> {
  const b: Record<string, unknown> = { promotion_type: p.tipo };
  if (CON_LEALTAD.has(p.tipo)) {
    b.promotion_id = p.promotion_id;
    if (precio) { b.deal_price = precio; b.top_deal_price = precioLealtad(p.tipo, precio, p.precio_min ?? null); }
  } else if (conStock(p.tipo)) {
    // Como lo manda el sistema de Pret (probado): precio y stock, sin promotion_id.
    b.deal_price = precio;
    b.stock = stock;
  } else {
    b.promotion_id = p.promotion_id;
    if (p.offer_id) b.offer_id = p.offer_id;
  }
  return b;
}

/** Consulta para salir de una promoción (DELETE /seller-promotions/items/{id}). En las co-fondeadas (SMART, PRICE_MATCHING)
 *  ML exige también el offer_id: sin él responde «Offer id is required» (56 intentos fallidos de Florinda, 14–16/12/2026). */
export const SALIR_CON_OFERTA = new Set(["SMART", "PRICE_MATCHING", "PRICE_MATCHING_MELI_ALL"]);
export function consultaSalir(p: { tipo: string; promotion_id: string | null; offer_id: string | null }): URLSearchParams {
  const q = new URLSearchParams({ promotion_type: p.tipo, app_version: "v2" });
  if (p.promotion_id) q.set("promotion_id", p.promotion_id);
  if (p.offer_id && (!p.promotion_id || SALIR_CON_OFERTA.has(p.tipo))) q.set("offer_id", p.offer_id);
  return q;
}

export const NOMBRE_TIPO: Record<string, string> = {
  DEAL: "Campaña de Mercado Libre", MARKETPLACE_CAMPAIGN: "Campaña co-fondeada", SMART: "Co-fondeada automática",
  PRICE_MATCHING: "Precio competitivo", LIGHTNING: "Oferta relámpago", DOD: "Oferta del día",
  UNHEALTHY_STOCK: "Liquidación de stock", PRE_NEGOTIATED: "Descuento pre-acordado", PRICE_DISCOUNT: "Descuento propio",
  SELLER_CAMPAIGN: "Campaña del vendedor", VOLUME: "Descuento por volumen", SELLER_COUPON_CAMPAIGN: "Cupón del vendedor",
};

/** Lee y valida la configuración que manda la pantalla. */
export function leerConfig(b: Record<string, unknown>): { ok: true; cfg: Config } | { ok: false; error: string } {
  const margen = Number(b.margen_min);
  if (!(margen >= 0 && margen < 90)) return { ok: false, error: "El margen mínimo tiene que estar entre 0 y 89 %." };
  const modo = String(b.relampago ?? "manual");
  if (!["manual", "minimo", "fijo", "maximo"].includes(modo)) return { ok: false, error: "Opción de relámpago inválida." };
  const fijo = b.relampago_fijo == null || b.relampago_fijo === "" ? null : Math.round(Number(b.relampago_fijo));
  if (modo === "fijo" && !(fijo != null && fijo > 0 && fijo <= 10000)) return { ok: false, error: "Escribí cuántas unidades para las relámpago." };
  return { ok: true, cfg: { margen_min: Math.round(margen * 10) / 10, auto: b.auto === true, relampago: modo as Config["relampago"], relampago_fijo: fijo } };
}
