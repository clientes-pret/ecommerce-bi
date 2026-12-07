// Vista de solo lectura de las ventas de revendedores: quién puede verla y qué cuentas entran (sin red).
// Tests: deno test supabase/functions/rev-ventas/logic_test.ts

/** Permiso que se suma al rol (se guarda en app_metadata.permisos: solo lo puede escribir el servidor). */
export const PERMISO = "rev_ventas";

/** Dueño y admin ya ven todo, igual que quien tiene el sistema Revendedores; el resto del equipo, solo con el permiso.
 *  Sin rol en el equipo no ve nadie. */
export function puedeVer(rol: string | null | undefined, appMetadata: unknown, sistemas?: string[] | null): boolean {
  if (!rol) return false;
  if (rol === "dueno" || rol === "admin" || sistemas?.includes("revendedores")) return true;
  const permisos = (appMetadata as { permisos?: unknown } | null | undefined)?.permisos;
  return Array.isArray(permisos) && permisos.includes(PERMISO);
}

/** Las cuentas propias (Pret, Lavan) no son revendedores, salvo las de "solo publicar". Mismo criterio que
 *  Administración (rev-publicar/admin.ts), para que los totales salgan iguales. */
export function soloRevendedores<T extends { ml_user_id: number; solo_publicaciones?: boolean | null }>(revs: T[], propias: unknown): T[] {
  const ids = Array.isArray(propias) ? propias.map(Number) : [];
  return revs.filter((r) => !ids.includes(Number(r.ml_user_id)) || r.solo_publicaciones === true);
}
