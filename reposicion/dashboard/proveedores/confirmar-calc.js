// Cuentas de "Revisar y armar OC": qué proponer para pedir y qué pasa con lo que ya estaba pedido.
// No escribe nada. Pruebas: deno test reposicion/tests/confirmar_test.js

/** f: fila de prov_saldo. Devuelve lo que hace falta, la respuesta vigente y la propuesta inicial. */
export function preparar(f) {
  const otrosU = (f.otros || []).reduce((s, o) => s + o.pend_u, 0);
  const nec = (f.nec_dep || 0) + (f.nec_full || 0);
  const tope = Math.max(0, nec - otrosU);              // lo que falta para 30 días, sin lo pedido a otros
  const r = f.respuesta && !f.respuesta.vieja ? f.respuesta : null;
  const noTiene = !!r && r.no_entrega;
  let propuesta = 0;
  if (r && !noTiene) {
    const confirmado = r.unidad === "unidades" ? r.cantidad : null;
    // Nunca se propone más de lo que hace falta, aunque confirme más. Solo fecha (sin cantidad): lo que falta.
    propuesta = confirmado ? Math.min(confirmado, tope) : r.fecha ? tope : 0;
  }
  const pendiente = (f.pend_u || 0) + (f.pend_b || 0) > 0;
  return { ...f, otrosU, nec, tope, resp: r, noTiene, pendiente, propuesta, cancelarInicial: noTiene && pendiente };
}

export const cantidad = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= 100000 ? n : 0;
};

/** pedir: Map sku → texto escrito. cancelar: Set de sku. */
export function resumen(filas, pedir, cancelar) {
  const nuevas = [], bajas = [], quedan = [];
  for (const f of filas) {
    const q = cantidad(pedir.get(f.sku));
    if (q) nuevas.push({ ...f, q });
    else if (f.pendiente && cancelar.has(f.sku)) bajas.push(f);
    else if (f.pendiente) quedan.push(f);
  }
  const s = (fs, k) => fs.reduce((t, f) => t + (f[k] || 0), 0);
  return {
    items: nuevas.map((f) => ({ sku: f.sku, cantidad: f.q })),
    lineasCanceladas: bajas.flatMap((f) => f.lineas.map((l) => l.item)),
    nuevas, bajas, quedan,
    pedirU: s(nuevas, "q"), reemplazaU: s(nuevas, "pend_u"), reemplazaB: s(nuevas, "pend_b"),
    cancelaU: s(bajas, "pend_u"), cancelaB: s(bajas, "pend_b"),
    quedaU: s(quedan, "pend_u"), quedaB: s(quedan, "pend_b"),
  };
}
