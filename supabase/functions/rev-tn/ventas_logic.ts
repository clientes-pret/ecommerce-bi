// supabase/functions/rev-tn/ventas_logic.ts
//
// Ventas de la Tienda Nube del revendedor (fase 3, 14/12/2026): reglas puras (sin red ni base).
// Tests: deno test supabase/functions/rev-tn/ventas_logic_test.ts
//
// Misma idea que las ventas de Mercado Libre (rev-ordenes): una venta paga y no cancelada se registra; si después se
// cancela, la fila pasa a 'cancelada' y el stock vuelve solo si el paquete no había salido del depósito. Solo cuentan las
// variantes publicadas o vinculadas desde el panel (regla del usuario): lo demás que venda el revendedor es suyo.

export interface LineaTN { product_id?: number | null; variant_id?: number | string | null; quantity?: number | string | null; price?: number | string | null; sku?: string | null }
export interface OrdenTN {
  id: number;
  number?: number | null;
  status?: string | null; // open | closed | cancelled
  payment_status?: string | null; // pending | authorized | paid | partially_paid | abandoned | refunded | partially_refunded | voided
  shipping_status?: string | null; // unpacked | unfulfilled | fulfilled (y variantes viejas: unshipped | shipped)
  created_at?: string | null;
  products?: LineaTN[];
}

/** 'sombra' = venta para registrar; 'cancelada'; null = todavía no está paga (no se registra; vuelve a avisar al pagarse).
 *  Un reembolso total o un pago anulado cuentan como cancelación. Un reembolso parcial sigue siendo venta. */
export function estadoOrdenTN(o: OrdenTN): "sombra" | "cancelada" | null {
  const pago = (o.payment_status ?? "").toLowerCase();
  if ((o.status ?? "").toLowerCase() === "cancelled" || pago === "refunded" || pago === "voided") return "cancelada";
  if (pago === "paid" || pago === "partially_refunded") return "sombra";
  return null;
}

const SALIO = new Set(["fulfilled", "shipped", "delivered"]);
const NO_SALIO = new Set(["unpacked", "unfulfilled", "unshipped", "packed"]);

/** ¿El paquete ya había salido del depósito? null = no se sabe. */
export function despachadaTN(o: OrdenTN): boolean | null {
  const s = (o.shipping_status ?? "").toLowerCase();
  if (SALIO.has(s)) return true;
  if (NO_SALIO.has(s)) return false;
  return null;
}

export interface LineaVenta { sku: string; cantidad: number; precio_unitario: number | null }

/** Líneas de la orden que son de Pret a Home: las variantes vinculadas (variant_id → SKU nuestro). Un mismo SKU en dos
 *  líneas se suma (la base guarda una fila por orden y SKU); el precio es el promedio por unidad. */
export function lineasVentaTN(o: OrdenTN, vinculadas: Map<number, string>): LineaVenta[] {
  const porSku = new Map<string, { sku: string; cantidad: number; total: number; conPrecio: number }>();
  for (const l of o.products ?? []) {
    const sku = vinculadas.get(Number(l.variant_id));
    const cant = Math.floor(Number(l.quantity));
    if (!sku || !(cant > 0)) continue;
    const precio = l.price == null || l.price === "" ? NaN : Number(l.price);
    const k = sku.trim().toLowerCase();
    const a = porSku.get(k) ?? { sku, cantidad: 0, total: 0, conPrecio: 0 };
    a.cantidad += cant;
    if (Number.isFinite(precio) && precio >= 0) { a.total += precio * cant; a.conPrecio += cant; }
    porSku.set(k, a);
  }
  return [...porSku.values()].map((a) => ({
    sku: a.sku, cantidad: a.cantidad,
    precio_unitario: a.conPrecio === a.cantidad ? Math.round((a.total / a.cantidad) * 100) / 100 : null,
  }));
}

/** Los avisos de ventas que importan (los de productos y la desinstalación se manejan aparte). */
export const esAvisoDeVenta = (evento: string) => evento === "order/paid" || evento === "order/cancelled" || evento === "order/updated";
