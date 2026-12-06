// supabase/functions/rev-ordenes/publicaciones.ts
//
// Lee las publicaciones vinculadas de UNA orden. Antes se leía la tabla entera de una vez, pero la API corta en 1.000
// filas: con miles de publicaciones, la mayoría de los vínculos no se veía (3/12/2026).

import { leerPaginado } from "../_shared/paginar.ts";
import type { OrdenML, PublicacionRev } from "./logic.ts";

// deno-lint-ignore no-explicit-any
export async function publicacionesDeOrden(supabase: any, revendedorId: number, orden: OrdenML): Promise<PublicacionRev[]> {
  const items = [...new Set((orden.order_items ?? []).map((l) => l.item.id))];
  if (!items.length) return [];
  try {
    return await leerPaginado<PublicacionRev>((desde, hasta) =>
      supabase.from("rev_publicaciones").select("ml_item_id,ml_variation_id,sku,vinculo")
        .eq("revendedor_id", revendedorId).in("ml_item_id", items).order("id").range(desde, hasta)
    );
  } catch (e) {
    throw new Error(`rev_publicaciones: ${e instanceof Error ? e.message : e}`);
  }
}
