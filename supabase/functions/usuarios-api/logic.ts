// Reglas de la plataforma Usuarios y accesos (puras, sin red): quién puede dar o quitar qué.
// Tests: deno test supabase/functions/usuarios-api/logic_test.ts

/** Dueño y admin entran a todo; "equipo" solo a los sistemas tildados. Los roles viejos (marketing, mercadolibre,
 *  deposito) siguen guardados en quien ya los tenía, pero no dan acceso por sí solos. */
export const ROLES_EQUIPO = ["dueno", "admin", "equipo"];
export const ADMINISTRAN = ["dueno", "admin"];
/** Permiso extra que se suma al rol: ver las ventas de revendedores, sin poder cambiar nada (función rev-ventas). */
export const PERMISO_VENTAS = "rev_ventas";
/** Sistemas que se pueden tildar (mismas claves que la base y reposicion/dashboard/sistemas.js). "Usuarios y
 *  accesos" no está: queda solo para dueños y administradores. */
export const SISTEMAS = ["reposicion", "gestion", "logistica", "marketing", "operaciones", "mercadolibre", "recepcion", "kits", "revendedores", "revendedores_ventas", "fabricacion", "ingreso"];
export const DOMINIO_USUARIOS = "usuarios.revendedores.pretahome.com.ar";
const DOMINIO_CHOFERES = "choferes.pretahome.invalid";

export type UsuarioAuth = {
  id: string;
  email?: string | null;
  last_sign_in_at?: string | null;
  banned_until?: string | null;
  app_metadata?: { providers?: string[]; permisos?: unknown } | null;
};
export type Perfil = { id: string; nombre: string | null; rol: string | null; sistemas?: string[] | null };
export type Vinculo = { user_id: string; revendedor_id: number };
export type Revendedor = { id: number; nickname: string | null };
export type Quien = { id: string; rol: string };

/** Lo que se le muestra a la pantalla. Solo estos campos: nunca contraseñas ni datos de la sesión. */
export type Fila = {
  id: string;
  usuario: string;
  tipo: "equipo" | "revendedor" | "sin_acceso";
  nombre: string | null;
  rol: string | null;
  revendedor_id: number | null;
  cuenta: string | null;
  google: boolean;
  ve_ventas: boolean;
  sistemas: string[];
  ultimo_ingreso: string | null;
};

export function armarLista(usuarios: UsuarioAuth[], perfiles: Perfil[], vinculos: Vinculo[], revendedores: Revendedor[]): Fila[] {
  const perfil = new Map(perfiles.map((p) => [p.id, p]));
  const vinculo = new Map(vinculos.map((v) => [v.user_id, v.revendedor_id]));
  const cuenta = new Map(revendedores.map((r) => [r.id, r.nickname]));
  // Los choferes de Logística se manejan en su propia pantalla: acá no aparecen ni se les puede dar otro acceso.
  return usuarios.filter((u) => !(u.email ?? "").endsWith("@" + DOMINIO_CHOFERES)).map((u): Fila => {
    const p = perfil.get(u.id), r = p ? undefined : vinculo.get(u.id);
    const email = u.email ?? "";
    return {
      id: u.id,
      usuario: email.endsWith("@" + DOMINIO_USUARIOS) ? email.split("@")[0] : email,
      tipo: p ? "equipo" : r != null ? "revendedor" : "sin_acceso",
      nombre: p?.nombre ?? null,
      rol: p?.rol ?? null,
      revendedor_id: r ?? null,
      cuenta: r != null ? cuenta.get(r) ?? `Cuenta ${r}` : null,
      google: u.app_metadata?.providers?.includes("google") ?? false,
      ve_ventas: !!p && permisosDe(u.app_metadata).includes(PERMISO_VENTAS),
      sistemas: (p?.sistemas ?? []).filter((x) => SISTEMAS.includes(x)),
      ultimo_ingreso: u.last_sign_in_at ?? null,
    };
  });
}

export function emailValido(v: unknown): string {
  const e = String(v ?? "").trim().toLowerCase();
  if (e.length > 120 || !/^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(e)) throw new Error("Escribí un email completo, por ejemplo nombre@gmail.com.");
  if (e.endsWith("@" + DOMINIO_CHOFERES)) throw new Error("Ese es un chofer: se maneja desde Logística → Choferes.");
  if (e.endsWith("@" + DOMINIO_USUARIOS)) throw new Error("Ese es un usuario sin email: se crea desde Revendedores → Administración.");
  return e;
}

export type Alta =
  | { email: string; tipo: "equipo"; nombre: string; rol: string; sistemas: string[] }
  | { email: string; tipo: "revendedor"; revendedor_id: number };

export function validarAlta(quien: Quien, b: Record<string, unknown>, revendedores: Revendedor[]): Alta {
  const email = emailValido(b.email);
  if (b.tipo === "revendedor") {
    const id = Number(b.revendedor_id);
    if (!revendedores.some((r) => r.id === id)) throw new Error("Elegí la cuenta del revendedor.");
    return { email, tipo: "revendedor", revendedor_id: id };
  }
  if (b.tipo !== "equipo") throw new Error("Elegí si es del equipo o un revendedor.");
  const nombre = String(b.nombre ?? "").trim();
  if (!nombre || nombre.length > 60) throw new Error("Escribí el nombre de la persona (hasta 60 letras).");
  const rol = validarRol(quien, b.rol);
  const sistemas = ADMINISTRAN.includes(rol) ? [] : SISTEMAS.filter((x) => Array.isArray(b.sistemas) && b.sistemas.includes(x));
  if (!ADMINISTRAN.includes(rol) && !sistemas.length) throw new Error("Tildá al menos un sistema.");
  return { email, tipo: "equipo", nombre, rol, sistemas };
}

export function validarRol(quien: Quien, v: unknown): string {
  const rol = String(v ?? "");
  if (!ROLES_EQUIPO.includes(rol)) throw new Error("Elegí un rol.");
  if (rol === "dueno" && quien.rol !== "dueno") throw new Error("Solo un dueño puede dar el rol de dueño.");
  return rol;
}

/** Frenos para cambiar o quitar el acceso de alguien que ya lo tiene. */
export function puedeTocar(quien: Quien, destino: Fila): void {
  if (destino.id === quien.id) throw new Error("No podés cambiar ni quitar tu propio acceso.");
  if (destino.rol === "dueno" && quien.rol !== "dueno") throw new Error("Solo un dueño puede cambiar o quitar a otro dueño.");
}

export function permisosDe(appMetadata: unknown): string[] {
  const v = (appMetadata as { permisos?: unknown } | null | undefined)?.permisos;
  return Array.isArray(v) ? v.map(String) : [];
}

/** Dar o sacar "ver ventas de revendedores". Dueño y admin ya las ven por su rol. */
export function validarVentas(quien: Quien, destino: Fila, valor: unknown): boolean {
  puedeTocar(quien, destino);
  if (destino.tipo !== "equipo") throw new Error("Este permiso es solo para alguien del equipo.");
  if (ADMINISTRAN.includes(destino.rol ?? "")) throw new Error("Dueños y administradores ya ven las ventas por su rol.");
  if (typeof valor !== "boolean") throw new Error("Falta decir si se da o se saca el permiso.");
  return valor;
}

/** Tildar o destildar un sistema. Dueño y admin ya entran a todos por su rol. */
export function validarSistema(quien: Quien, destino: Fila, sistema: unknown, valor: unknown): { sistemas: string[]; sistema: string; dar: boolean } {
  puedeTocar(quien, destino);
  if (destino.tipo !== "equipo") throw new Error("Los sistemas son solo para alguien del equipo.");
  if (ADMINISTRAN.includes(destino.rol ?? "")) throw new Error("Dueños y administradores ya entran a todo por su rol.");
  if (typeof sistema !== "string" || !SISTEMAS.includes(sistema)) throw new Error("Ese sistema no se puede dar.");
  if (typeof valor !== "boolean") throw new Error("Falta decir si se da o se saca.");
  return { sistema, dar: valor, sistemas: conPermiso(destino.sistemas, sistema, valor) };
}

/** La lista de permisos que queda al dar o sacar uno, sin tocar los demás. */
export function conPermiso(actuales: string[], permiso: string, tiene: boolean): string[] {
  const resto = actuales.filter((x) => x !== permiso);
  return tiene ? [...resto, permiso] : resto;
}

/** Al autorizar un email que ya existe: solo se puede si hoy no tiene ningún acceso. */
export function yaTieneAcceso(f: Fila): string | null {
  if (f.tipo === "equipo") return "Ese email ya tiene acceso como equipo. Cambiale el rol en la lista.";
  if (f.tipo === "revendedor") return `Ese email ya tiene acceso como revendedor (${f.cuenta}). Primero quitale el acceso.`;
  return null;
}
