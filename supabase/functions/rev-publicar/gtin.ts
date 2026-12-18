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

// Código generado (18/12/2026, pedido del usuario: Pret fabrica y no tiene códigos registrados; en sus propias publicaciones
// de ML carga códigos inventados). Hay categorías (sábanas MLA30059, MLA417930, MLA30097…) que exigen GTIN y no aceptan
// EMPTY_GTIN_REASON. Solo en ese caso se usa un código de 13 dígitos con formato válido (779 + 9 al azar + dígito de
// control), guardado por revendedor y SKU en rev_gtin_generado para reutilizarlo.

/** ¿ML rechaza porque la categoría exige GTIN? */
export function esGtinRequerido(errores: string[]): boolean {
  return errores.some((e) => /attributes \[GTIN\] are required/i.test(e));
}

/** Dígito de control EAN-13 para los primeros 12 dígitos. */
export function digitoControl(doce: string): number {
  if (!/^\d{12}$/.test(doce)) throw new Error("Se esperaban 12 dígitos");
  let s = 0;
  for (let i = 0; i < 12; i++) s += Number(doce[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (s % 10)) % 10;
}

/** Código EAN-13 nuevo, con prefijo 779 (Argentina) y dígito de control correcto. */
export function generarGtin(azar: () => number = Math.random): string {
  let doce = "779";
  while (doce.length < 12) doce += String(Math.floor(azar() * 10) % 10);
  return doce + digitoControl(doce);
}

/** ¿Es un EAN-13 con el dígito de control bien? */
export function gtinValido(codigo: string): boolean {
  return /^\d{13}$/.test(codigo) && digitoControl(codigo.slice(0, 12)) === Number(codigo[12]);
}

/** El mismo payload con este GTIN (sin EMPTY_GTIN_REASON ni otro GTIN). */
export function conGtin<T extends Record<string, unknown>>(payload: T, codigo: string): T {
  const attrs = (payload.attributes ?? []) as Attr[];
  return {
    ...payload,
    attributes: [...attrs.filter((a) => a.id !== "GTIN" && a.id !== "EMPTY_GTIN_REASON"), { id: "GTIN", value_name: codigo }],
  };
}

/** Código de barras que carga el revendedor: 8, 12, 13 o 14 dígitos con el dígito de control bien (GTIN). */
export function codigoBarrasValido(codigo: string): boolean {
  if (!/^(\d{8}|\d{12,14})$/.test(codigo)) return false;
  const d = codigo.split("").map(Number), ctrl = d.pop()!;
  let s = 0;
  for (let i = d.length - 1, w = 3; i >= 0; i--, w = w === 3 ? 1 : 3) s += d[i] * w;
  return (10 - (s % 10)) % 10 === ctrl;
}
