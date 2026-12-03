// Cuánto le entra al revendedor por cada venta de Mercado Libre (sin red). Tests: deno test supabase/functions/rev-recibido/
// Mismo criterio que el Scorecard de ML (reposicion/scorecard_ml_sync.py): el neto que acredita MercadoPago por cada pago
// aprobado; si un pago cubre un carrito (varias órdenes), a cada orden le toca según su valor.

export type Pago = { neto: number; monto: number };

/** Neto de una orden. `estados` = estado de cada pago de la orden; `aprobados` = los aprobados, ya leídos en MercadoPago.
 *  null = todavía no se sabe (plata retenida por un reclamo); 0 = no le entra nada (devuelto). */
export function netoDeOrden(totalOrden: number, estados: string[], aprobados: Pago[]): number | null {
  if (!aprobados.length) return estados.includes("in_mediation") || !estados.length ? null : 0;
  return aprobados.reduce((s, p) => s + (p.monto > 0 ? p.neto * Math.min(totalOrden / p.monto, 1) : p.neto), 0);
}

/** Reparte el neto de la orden entre las líneas registradas según su valor. `totalProductos` incluye todo lo que tiene
 *  la orden, también lo que no es de Pret a Home (a eso no se le asigna nada acá). */
export function repartir(neto: number, totalProductos: number, filas: { id: number; cantidad: number; precio_unitario: number | null }[]) {
  return filas.map((f) => {
    const valor = f.cantidad * Number(f.precio_unitario ?? 0);
    const parte = totalProductos > 0 && valor > 0 ? Math.min(valor / totalProductos, 1) : null;
    return { id: f.id, recibido: parte == null ? null : Math.round(neto * parte * 100) / 100 };
  });
}
