// supabase/functions/rev-publicar/gtin.ts
//
// Código universal (GTIN) repetido (14/12/2026, pedido del usuario). La publicación tradicional de un producto de proveedor
// copia el GTIN de la de Pret, pero Mercado Libre deja usar cada GTIN en una sola categoría y con una sola marca por cuenta:
// "Ingresá un código universal que no hayas usado en la publicación de otra categoría" (o "de otra marca"). Pasa, por
// ejemplo, cuando el proveedor usa el mismo código para todos los colores y Pret los tiene en publicaciones de categorías
// distintas (~230 productos de 4 revendedores entre el 27/11 y el 14/12). En ese caso se reintenta sin GTIN, declarando
// que el producto no tiene código registrado (lo mismo que con marca propia).

export const SIN_GTIN = "El producto no tiene código registrado";

/** ¿Alguno de los errores de ML es el del código universal ya usado en otra categoría o marca? */
export function esGtinRepetido(errores: string[]): boolean {
  return errores.some((e) => /c[oó]digo universal que no hayas usado/i.test(e));
}

type Attr = { id: string; value_name?: string | null; value_id?: string | null };

/** El mismo payload sin GTIN y con EMPTY_GTIN_REASON. null si no llevaba GTIN (no hay nada que reintentar). */
export function sinGtin<T extends Record<string, unknown>>(payload: T): T | null {
  const attrs = (payload.attributes ?? []) as Attr[];
  if (!attrs.some((a) => a.id === "GTIN")) return null;
  return {
    ...payload,
    attributes: [
      ...attrs.filter((a) => a.id !== "GTIN" && a.id !== "EMPTY_GTIN_REASON"),
      { id: "EMPTY_GTIN_REASON", value_name: SIN_GTIN },
    ],
  };
}
