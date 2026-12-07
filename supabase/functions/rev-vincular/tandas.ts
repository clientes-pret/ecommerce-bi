// supabase/functions/rev-vincular/tandas.ts
//
// Una cuenta grande no entra en una sola llamada: Supabase la corta por tiempo de procesador ("CPU Time exceeded") y no
// queda nada anotado (MAJANEHOME, 4/12 al 7/12/2026: figuraban pausadas publicaciones que estaban activas). Por eso se
// lee de a tandas: cada llamada guarda lo suyo y lanza la siguiente pasándole lo que falta.
//
// Una fila sin SKU puede tomarlo de otra publicación del mismo "producto de usuario" que esté en otra tanda
// (completarPorProductoDeUsuario): esas filas se dejan para el final, cuando ya se leyó toda la cuenta.

import { completarPorProductoDeUsuario, normSku, type VinculoML } from "./logic.ts";

export const TANDA = 300;

export interface Cuentas {
  vinculos_leidos: number;
  nuevas: number;
  actualizadas: number;
  sin_cambios: number;
  sin_reconocer: number;
}

/** Lo que viaja de una llamada a la siguiente. */
export interface Paso {
  inicio: number;
  total: number;
  truncado: boolean;
  ids: string[]; // publicaciones que faltan leer
  skus: Record<string, string | null>; // producto de usuario → SKU visto (null: hay SKU distintos, no se usa)
  pendientes: VinculoML[]; // filas sin SKU que esperan a que se lea toda la cuenta
  cuentas: Cuentas;
}

export const pasoInicial = (ids: string[], truncado: boolean, inicio: number): Paso => ({
  inicio, total: ids.length, truncado, ids, skus: {}, pendientes: [],
  cuentas: { vinculos_leidos: 0, nuevas: 0, actualizadas: 0, sin_cambios: 0, sin_reconocer: 0 },
});

export function anotarSkus(skus: Paso["skus"], filas: VinculoML[]): void {
  for (const v of filas) {
    if (!v.producto_usuario || !v.sku_ml) continue;
    const previo = skus[v.producto_usuario];
    if (previo === undefined) skus[v.producto_usuario] = v.sku_ml;
    else if (previo !== null && normSku(previo) !== normSku(v.sku_ml)) skus[v.producto_usuario] = null;
  }
}

/** `listas` se pueden guardar ya; `pendientes` dependen de publicaciones que pueden no haberse leído todavía. */
export function separar(filas: VinculoML[]): { listas: VinculoML[]; pendientes: VinculoML[] } {
  return {
    listas: filas.filter((v) => v.sku_ml || !v.producto_usuario),
    pendientes: filas.filter((v) => !v.sku_ml && v.producto_usuario),
  };
}

export function resolver(pendientes: VinculoML[], skus: Paso["skus"]): VinculoML[] {
  const vistos = pendientes.flatMap((p) => {
    const sku = skus[p.producto_usuario!];
    return sku ? [{ ...p, sku_ml: sku }] : [];
  });
  return completarPorProductoDeUsuario(pendientes, vistos);
}

export const falta = (p: Paso) => p.ids.length > 0 || p.pendientes.length > 0;
