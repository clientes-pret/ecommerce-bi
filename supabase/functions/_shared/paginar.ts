// supabase/functions/_shared/paginar.ts
//
// La API de Supabase devuelve como máximo 1.000 filas por pedido, aunque se le pida un `.limit()` mayor, y no avisa.
// Toda lectura que pueda pasar ese número se hace de a páginas, con un orden fijo (sin orden, Postgres puede repetir
// filas entre páginas y saltearse otras).

export const FILAS_POR_PAGINA = 1000;

/** Junta las páginas hasta que una venga incompleta o se llegue a `maximo` filas. `pagina` arma una consulta nueva y
 *  ordenada para el tramo [desde, hasta]. Un error corta la lectura: nunca se devuelve una lista a medias. */
export async function leerPaginado<T>(
  pagina: (desde: number, hasta: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
  maximo = Infinity,
): Promise<T[]> {
  const filas: T[] = [];
  while (filas.length < maximo) {
    const pedidas = Math.min(FILAS_POR_PAGINA, maximo - filas.length);
    const { data, error } = await pagina(filas.length, filas.length + pedidas - 1);
    if (error) throw new Error(error.message);
    const tramo = (data ?? []) as T[];
    filas.push(...tramo);
    if (tramo.length < pedidas) break;
  }
  return filas;
}
