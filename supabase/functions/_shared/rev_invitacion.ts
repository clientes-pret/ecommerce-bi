// Reglas de las invitaciones para conectar una cuenta de revendedor y del estado con que queda (puras, sin red).
// Tests: deno test supabase/functions/_shared/rev_invitacion_test.ts

export const DIAS_INVITACION = 7;

const hex = (b: ArrayBuffer | Uint8Array) => Array.from(new Uint8Array(b as ArrayBuffer)).map((x) => x.toString(16).padStart(2, "0")).join("");

export const nuevoCodigo = () => hex(crypto.getRandomValues(new Uint8Array(24)));
export const esCodigo = (v: string) => /^[0-9a-f]{48}$/.test(v);
export const huella = async (codigo: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(codigo)));
export const venceEl = (ahora = Date.now()) => new Date(ahora + DIAS_INVITACION * 86400_000).toISOString();

export interface Anterior { estado: string; aprobado_at: string | null; desactivado_at: string | null }

/** Con qué estado queda una cuenta que se acaba de (re)conectar. Conectar nunca aprueba ni reactiva a nadie. */
export function estadoAlConectar(anterior: Anterior | null, esPropia: boolean): string {
  if (esPropia) return "pausado"; // cuentas del dueño: solo lectura, nunca revendedor
  if (!anterior?.aprobado_at) return "pendiente";
  if (anterior.desactivado_at || anterior.estado === "inactivo") return "inactivo";
  if (anterior.estado === "pausado") return "pausado";
  return "activo"; // ya aprobada y en regla (por ejemplo, se había desconectado)
}

/** Qué se guarda cuando el administrador activa una cuenta. En la primera aprobación se corre `conectado_at`: las
 *  ventas anteriores a ese momento no se registran. */
export function datosAlActivar(aprobado_at: string | null, ahora = new Date().toISOString()): Record<string, string | null> {
  return {
    estado: "activo", desactivado_modo: null, desactivado_at: null, actualizado_at: ahora,
    ...(aprobado_at ? {} : { aprobado_at: ahora, conectado_at: ahora }),
  };
}
