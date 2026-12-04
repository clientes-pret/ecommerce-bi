// Datos propios de la pantalla "Qué hacer hoy": demora de cada proveedor, tareas pospuestas, lo que contestaron los
// proveedores por su link y las ventas recientes. Los pedidos y productos salen de /pedidos y /productos.
// Nunca devuelve el token de los links: eso se maneja desde el panel, con usuario.

export type Respuesta = {
  proveedor: string;
  sku: string;
  unidad: string | null;
  cantidad: number | null;
  fecha_entrega: string | null;
  no_entrega: boolean;
  creado_at: string;
};

/** La última respuesta de cada proveedor + SKU (las filas vienen en cualquier orden). */
export function ultimas(filas: Respuesta[]): Respuesta[] {
  const m = new Map<string, Respuesta>();
  for (const f of filas) {
    const k = `${f.proveedor}\u0000${f.sku}`;
    const ya = m.get(k);
    if (!ya || f.creado_at > ya.creado_at) m.set(k, f);
  }
  return [...m.values()];
}

export function diasValidos(d: unknown): number | null {
  const n = Number(d);
  return Number.isInteger(n) && n >= 1 && n <= 180 ? n : null;
}

/** Fecha "hasta" de una tarea pospuesta: hoy + dias (1 a 90). */
export function hastaFecha(hoy: string, dias: unknown): string | null {
  const n = Number(dias);
  if (!Number.isInteger(n) || n < 1 || n > 90) return null;
  return new Date(Date.parse(`${hoy}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
}

export const claveValida = (c: unknown): string | null =>
  typeof c === "string" && /^(pedir|mover|reclamar|disparo)\|.{1,160}$/.test(c) ? c : null;
