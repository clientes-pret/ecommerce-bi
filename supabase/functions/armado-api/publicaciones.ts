// supabase/functions/armado-api/publicaciones.ts
//
// Ficha de las publicaciones de Mercado Libre (foto, variante, SKU) sin dependencias de red: se le pasa cómo pedir.
// La consulta vieja de a varias (`/items?ids=`) contesta 410 desde el 22/12/2026: va por `/items/bulk?ids=`, que devuelve
// `status_code` en vez de `code` y pide los campos con el prefijo `body.`. Además ML a veces rechaza la lectura de a
// varias desde los servidores de Supabase: lo que no llegue por ahí se pide de a una.

// deno-lint-ignore no-explicit-any
type Json = any;
export type Pedir = (ruta: string) => Promise<{ status: number; body: Json }>;

const POR_LOTE = 20;
const A_LA_VEZ = 8;

/** `campos` vacío = ficha completa con los atributos de cada variante (ahí viene el SKU). Lo que no se pudo leer no está. */
export async function leerPublicaciones(pedir: Pedir, ids: string[], campos: string[] = []): Promise<Map<string, Json>> {
  const pubs = new Map<string, Json>();
  const deLote = campos.length ? `attributes=${["status_code", ...campos.map((c) => `body.${c}`)].join(",")}` : "include_attributes=all";
  const deUna = campos.length ? `attributes=${campos.join(",")}` : "include_attributes=all";
  for (let i = 0; i < ids.length; i += POR_LOTE) {
    const r = await pedir(`/items/bulk?ids=${ids.slice(i, i + POR_LOTE).join(",")}&${deLote}`);
    if (!Array.isArray(r.body)) {
      console.error(`ML /items/bulk -> ${r.status}: se lee de a una`);
      break;
    }
    for (const x of r.body) if ((x.status_code ?? x.code ?? 200) === 200 && x.body?.id) pubs.set(String(x.body.id), x.body);
  }
  const faltan = ids.filter((id) => !pubs.has(id));
  let n = 0;
  await Promise.all(Array.from({ length: A_LA_VEZ }, async () => {
    while (n < faltan.length) {
      const r = await pedir(`/items/${faltan[n++]}?${deUna}`);
      if (r.body?.id) pubs.set(String(r.body.id), r.body);
    }
  }));
  if (pubs.size < ids.length) console.error(`ML: ${ids.length - pubs.size} de ${ids.length} publicaciones sin leer`);
  return pubs;
}

export function mlSku(cuerpo: Json): string {
  const sku = String(cuerpo?.seller_custom_field ?? cuerpo?.seller_sku ?? "").trim();
  if (sku) return sku;
  for (const a of cuerpo?.attributes ?? []) {
    if (a.id === "SELLER_SKU") return String(a.value_name ?? "").trim();
  }
  return "";
}

/** Lo que dice la orden de venta de una línea del envío: respaldo del SKU y la variante si la publicación no los da. */
export function lineaDeOrden(orden: Json, itemId: unknown, variacionId: unknown): { sku: string; variante: string[] } {
  const it = (orden?.order_items ?? []).find((x: Json) =>
    String(x.item?.id) === String(itemId) && String(x.item?.variation_id ?? "") === String(variacionId || ""))?.item;
  return {
    sku: String(it?.seller_sku ?? it?.seller_custom_field ?? "").trim(),
    variante: (it?.variation_attributes ?? []).map((a: Json) => String(a.value_name)),
  };
}
