// Estado en vivo de las ventas de Tienda Nube de los revendedores (ml_order_id = id de la orden en TN). Solo lee, con el
// acceso de la tienda de cada revendedor. La usan «Entregas del día» y «Ventas»: esos números no existen en Mercado Libre.

import { supabase } from "./nucleo.ts";
import { type EnVivo, vivoTN } from "./entregas_logic.ts";

const TN_API = "https://api.tiendanube.com/2025-03";
// Pedir un campo que no existe hace que Tienda Nube responda 500 (2/1/2027: shipping_option y shipping_tracking_number ya no
// están en la orden; el envío viene en fulfillments). Probar cualquier campo nuevo antes de agregarlo.
export const CAMPOS_TN = "status,shipping_status,customer,contact_name,fulfillments";
const TN_USER_AGENT = "PretAHomeRevendedores (info@pretahome.com)";

/** Las que no se pudieron leer no están en el resultado. */
export async function leerVivoTN(filas: { ml_order_id: number; tn_store_id?: number | null }[]): Promise<Map<number, EnVivo>> {
  const vivo = new Map<number, EnVivo>();
  const unicas = [...new Map(filas.map((f) => [f.ml_order_id, f])).values()];
  const storeIds = [...new Set(unicas.map((f) => Number(f.tn_store_id)).filter(Boolean))];
  if (!storeIds.length) return vivo;
  const tiendas = new Map<number, string>();
  const { data } = await supabase.from("rev_tn_tiendas").select("store_id,token").in("store_id", storeIds).eq("estado", "activa");
  for (const t of (data ?? []) as { store_id: number; token: string }[]) tiendas.set(Number(t.store_id), t.token);
  for (let i = 0; i < unicas.length; i += 8) {
    await Promise.all(unicas.slice(i, i + 8).map(async (f) => {
      const tok = tiendas.get(Number(f.tn_store_id));
      if (!tok) return;
      try {
        const r = await fetch(`${TN_API}/${f.tn_store_id}/orders/${f.ml_order_id}?fields=${CAMPOS_TN}`, {
          headers: { Authentication: `bearer ${tok}`, "User-Agent": TN_USER_AGENT },
        });
        if (r.ok) { const v = vivoTN(await r.json()); if (v) vivo.set(f.ml_order_id, v); }
        else { console.error(`TN GET orden de la tienda ${f.tn_store_id} -> ${r.status}`); await r.body?.cancel(); }
      } catch { /* queda «no pude leerla» */ }
    }));
  }
  return vivo;
}
