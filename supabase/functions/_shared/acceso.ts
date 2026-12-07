// Quién entra a cada sistema (misma regla que public.tiene_sistema en la base): dueño y admin a todo; el resto,
// solo a los que tiene tildados en Usuarios y accesos (cc_perfiles.sistemas). El rol por sí solo no da acceso.
export type PerfilAcceso = { rol?: string | null; sistemas?: string[] | null } | null | undefined;

export const esTotal = (p: PerfilAcceso) => p?.rol === "dueno" || p?.rol === "admin";

export const tieneSistema = (p: PerfilAcceso, ...claves: string[]) => !!p && (esTotal(p) || claves.some((c) => p.sistemas?.includes(c)));
