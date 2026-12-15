// supabase/functions/rev-publicar/atributos.ts
//
// Valores de atributo que ML ya no acepta (15/12/2026). La publicación del revendedor copia los atributos de la de Pret con
// su value_id. Si ML cambió la lista de valores de la categoría, la de Pret conserva el id viejo y la nueva se rechaza:
// "Attribute [MATTRESS_SIZE] is not valid, item values [(11609364:2 plazas)]" (hoy "2 plazas" es 1387960 en MLA30059).
// Se reintenta mandando solo el nombre ("2 plazas"), que ML traduce al valor vigente.

type Attr = { id: string; value_name?: string | null; value_id?: string | null };

/** Atributos que ML rechaza por valor no válido, según sus mensajes de error. */
export function atributosInvalidos(errores: string[]): string[] {
  const ids = new Set<string>();
  for (const e of errores) for (const m of e.matchAll(/Attribute \[([A-Z0-9_]+)\] is not valid/gi)) ids.add(m[1].toUpperCase());
  return [...ids];
}

/** El mismo payload sin el value_id de esos atributos (queda el nombre). null si no hay nada que sacar. */
export function sinValorViejo<T extends Record<string, unknown>>(payload: T, ids: string[]): T | null {
  const attrs = (payload.attributes ?? []) as Attr[];
  if (!attrs.some((a) => ids.includes(a.id) && a.value_id && a.value_name)) return null;
  return {
    ...payload,
    attributes: attrs.map((a) => ids.includes(a.id) && a.value_id && a.value_name ? { id: a.id, value_name: a.value_name } : a),
  };
}
