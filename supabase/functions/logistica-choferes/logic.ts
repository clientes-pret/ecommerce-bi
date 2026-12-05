// Reglas puras del alta de choferes. Pruebas: logic_test.ts.

/** Los choferes entran con usuario, no con email: por dentro se arma una dirección que no existe. */
export const DOMINIO_CHOFERES = "choferes.pretahome.invalid";
export const emailDe = (usuario: string) => `${usuario}@${DOMINIO_CHOFERES}`;

export function validarUsuario(v: unknown): string {
  const u = String(v ?? "").trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,30}$/.test(u)) throw new Error("El usuario tiene que tener de 3 a 30 letras o números, sin espacios ni acentos.");
  return u;
}

export function validarClave(v: unknown): string {
  const c = String(v ?? "");
  if (c.length < 8 || c.length > 72) throw new Error("La clave tiene que tener al menos 8 caracteres.");
  return c;
}

export function validarNombre(v: unknown): string {
  const n = String(v ?? "").replace(/\s+/g, " ").trim();
  if (n.length < 2 || n.length > 60) throw new Error("Escribí el nombre del chofer.");
  return n;
}
