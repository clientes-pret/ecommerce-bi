// Reglas de la plataforma Usuarios y accesos (puras, sin red): quién puede dar o quitar qué.
// Tests: deno test supabase/functions/usuarios-api/logic_test.ts

export const ROLES_EQUIPO = ["dueno", "admin", "marketing", "mercadolibre", "deposito"];
export const ADMINISTRAN = ["dueno", "admin"];
export const DOMINIO_USUARIOS = "usuarios.revendedores.pretahome.com.ar";

export type UsuarioAuth = {
  id: string;
  email?: string | null;
  last_sign_in_at?: string | null;
  banned_until?: string | null;
  app_metadata?: { providers?: string[] } | null;
};
export type Perfil = { id: string; nombre: string | null; rol: string | null };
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
  ultimo_ingreso: string | null;
};

export function armarLista(usuarios: UsuarioAuth[], perfiles: Perfil[], vinculos: Vinculo[], revendedores: Revendedor[]): Fila[] {
  const perfil = new Map(perfiles.map((p) => [p.id, p]));
  const vinculo = new Map(vinculos.map((v) => [v.user_id, v.revendedor_id]));
  const cuenta = new Map(revendedores.map((r) => [r.id, r.nickname]));
  return usuarios.map((u): Fila => {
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
      ultimo_ingreso: u.last_sign_in_at ?? null,
    };
  });
}

export function emailValido(v: unknown): string {
  const e = String(v ?? "").trim().toLowerCase();
  if (e.length > 120 || !/^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(e)) throw new Error("Escribí un email completo, por ejemplo nombre@gmail.com.");
  if (e.endsWith("@" + DOMINIO_USUARIOS)) throw new Error("Ese es un usuario sin email: se crea desde Revendedores → Administración.");
  return e;
}

export type Alta =
  | { email: string; tipo: "equipo"; nombre: string; rol: string }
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
  return { email, tipo: "equipo", nombre, rol: validarRol(quien, b.rol) };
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

/** Al autorizar un email que ya existe: solo se puede si hoy no tiene ningún acceso. */
export function yaTieneAcceso(f: Fila): string | null {
  if (f.tipo === "equipo") return "Ese email ya tiene acceso como equipo. Cambiale el rol en la lista.";
  if (f.tipo === "revendedor") return `Ese email ya tiene acceso como revendedor (${f.cuenta}). Primero quitale el acceso.`;
  return null;
}
