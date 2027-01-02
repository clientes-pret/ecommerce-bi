// reposicion/dashboard/revendedores/cobros-lib.js — cuentas de «Cobros» (sin red ni pantalla).
// Tests: deno test reposicion/tests/js/cobros_lib_test.js
import { mesesOC, nombreMes } from './cuenta-lib.js?v=2';

/** Meses para elegir (YYYY-MM), del más nuevo al más viejo: los que tienen ventas confirmadas en alguna cuenta y el actual. */
export const mesesDisponibles = (cuentas, mesActual) =>
  [...new Set([mesActual, ...cuentas.flatMap((c) => c.meses.map((m) => m.mes))])].sort().reverse();

/** El mes que se abre solo: el último cerrado con ventas (es el que se factura); si no hay, el actual. */
export const mesInicial = (meses, mesActual) => meses.find((m) => m < mesActual) ?? mesActual;

/** Una cuenta por revendedor con sus órdenes de compra por mes. `mesVenta(creado_at)` devuelve YYYY-MM. */
export const armarCuenta = (rev, ventas, pagos, mesVenta) => ({ ...rev, pagos, meses: mesesOC(ventas, mesVenta) });

/** Situación de una cuenta en un mes. Los pagos no dicen de qué mes son: cubren primero lo más viejo.
 *  `pendiente` = lo que falta cobrar de la OC de ese mes; `cobrado` = pagos con fecha en ese mes. */
export function situacion(cuenta, mes) {
  const m = cuenta.meses.find((x) => x.mes === mes) ?? null;
  const total = m?.oc.total ?? 0;
  const pagado = cuenta.pagos.reduce((s, p) => s + (Number(p.monto) || 0), 0);
  const antes = cuenta.meses.filter((x) => x.mes < mes).reduce((s, x) => s + x.oc.total, 0);
  const cubierto = Math.min(total, Math.max(0, pagado - antes));
  const cobrado = cuenta.pagos.filter((p) => String(p.fecha).slice(0, 7) === mes).reduce((s, p) => s + (Number(p.monto) || 0), 0);
  const estado = !total ? 'sin-oc' : cubierto >= total ? 'cobrada' : cubierto > 0 ? 'parcial' : 'pendiente';
  return { mes, nombre: nombreMes(mes), oc: m?.oc ?? null, total, cubierto, pendiente: total - cubierto, cobrado, estado };
}
