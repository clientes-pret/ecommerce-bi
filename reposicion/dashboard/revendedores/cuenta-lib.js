// reposicion/dashboard/revendedores/cuenta-lib.js — cuentas de «Mi cuenta» (sin red ni pantalla).
// Tests: deno test reposicion/tests/js/cuenta_lib_test.js
//
// Solo cuentan las órdenes confirmadas ('descontada'). `vendido` = Σ cantidad × precio de venta; `recibido` = Σ lo
// acreditado por MercadoPago (recibido_ml; `sinRecibido` = líneas que todavía no lo tienen); `costo` = Σ cantidad ×
// precio mayorista (`sinCosto` = líneas sin precio). Las semanas sin ventas ni pagos no aparecen.

const vacio = (k) => ({ k, ids: new Set(), unidades: 0, vendido: 0, recibido: 0, sinRecibido: 0, costo: 0, sinCosto: 0, pagado: 0 });
const cerrar = ({ ids, ...x }) => ({ ...x, ordenes: ids.size });

/** `semanaVenta(creado_at)` y `semanaPago(fecha)` devuelven el lunes (YYYY-MM-DD) de cada una. */
export function resumirCuenta(ventas, pagos, semanaVenta, semanaPago) {
  const semanas = new Map(), total = vacio('total');
  const sem = (k) => { if (!semanas.has(k)) semanas.set(k, vacio(k)); return semanas.get(k); };
  for (const v of ventas) {
    if (v.estado !== 'descontada') continue;
    const q = Number(v.cantidad) || 0, vendido = q * (Number(v.precio_unitario) || 0);
    for (const x of [total, sem(semanaVenta(v.creado_at))]) {
      x.ids.add(v.ml_order_id); x.unidades += q; x.vendido += vendido;
      if (v.recibido_ml == null) x.sinRecibido++;
      else x.recibido += Number(v.recibido_ml);
      if (v.precio_mayorista == null) x.sinCosto++;
      else x.costo += q * Number(v.precio_mayorista);
    }
  }
  for (const g of pagos) for (const x of [total, sem(semanaPago(g.fecha))]) x.pagado += Number(g.monto) || 0;
  return { total: cerrar(total), semanas: [...semanas.values()].map(cerrar).sort((a, b) => (a.k < b.k ? 1 : -1)) };
}

/** Líneas de la orden de compra de una semana (lunes `k`): las mismas ventas que suman al costo de esa semana
 *  (confirmadas), agrupadas por producto y precio mayorista. Las que todavía no tienen precio quedan aparte
 *  (`sinPrecio`) y no suman al total. */
export function lineasOC(ventas, k, semanaVenta) {
  const por = new Map(), sinPrecio = new Map();
  for (const v of ventas) {
    if (v.estado !== 'descontada' || semanaVenta(v.creado_at) !== k) continue;
    const q = Number(v.cantidad) || 0, precio = v.precio_mayorista == null ? null : Number(v.precio_mayorista);
    const destino = precio == null ? sinPrecio : por, clave = `${v.sku}|${precio}`;
    if (!destino.has(clave)) destino.set(clave, { sku: v.sku, producto: v.titulo || v.sku, cantidad: 0, precio, subtotal: 0 });
    const l = destino.get(clave);
    l.cantidad += q; if (precio != null) l.subtotal += q * precio;
  }
  const orden = (a, b) => String(a.producto).localeCompare(String(b.producto), 'es', { sensitivity: 'base' }) || String(a.sku).localeCompare(String(b.sku)) || (a.precio ?? 0) - (b.precio ?? 0);
  const lineas = [...por.values()].sort(orden);
  return { lineas, sinPrecio: [...sinPrecio.values()].sort(orden), unidades: lineas.reduce((s, l) => s + l.cantidad, 0), total: lineas.reduce((s, l) => s + l.subtotal, 0) };
}
