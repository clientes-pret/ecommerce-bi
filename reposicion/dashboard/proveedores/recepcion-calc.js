// Compara lo que se cargó en la app Ingreso de mercadería con lo que estaba pedido el día que llegó.
// Datos: rpc repo_recepcion_app. No escribe nada. Pruebas: deno test reposicion/tests/recepcion_calc_test.js

// «Mucho» de más o de menos: 20 % o más de lo esperado Y al menos 2 unidades. Por debajo se muestra, sin alertar.
export const MUCHO = { pct: 0.2, unidades: 2 };
const esMucho = (dif, esperado) => Math.abs(dif) >= MUCHO.unidades && Math.abs(dif) >= esperado * MUCHO.pct;

export const ALERTAS = ['no_pedido', 'de_mas', 'de_menos', 'sin_sku']; // en el orden en que se muestran

const t = (x) => Date.parse(x);

/**
 * Devuelve los ingresos (del más nuevo al más viejo) con `filas` (una por SKU), `alertas` y `faltan` (lo que era de las
 * mismas OC y todavía no entró). Cada fila: { clave, cantidad, esperado, dif, estado, ocs, despues }.
 *
 * Estados: ok · dif_chica · de_mas · de_menos · completado (llegó de menos y otro ingreso lo completó) · no_pedido ·
 *          bultos (se pidió en bultos: no se puede comparar) · sin_sku (producto nuevo, todavía sin SKU).
 *
 * Los ingresos se recorren del más viejo al más nuevo y van consumiendo las líneas pendientes, primero la más vieja:
 * lo que ya entró en un ingreso no se vuelve a esperar en el siguiente.
 */
export function comparar({ ingresos = [], items = [], lineas = [] }) {
  const porSku = new Map();
  for (const l of lineas) {
    const x = { ...l, desdeT: t(l.desde), cierraT: l.cierra ? t(l.cierra) : Infinity, usado: 0 };
    (porSku.get(l.clave) || porSku.set(l.clave, []).get(l.clave)).push(x);
  }
  for (const ls of porSku.values()) ls.sort((a, b) => a.desdeT - b.desdeT || a.id - b.id);

  const cuando = new Map(ingresos.map((i) => [i.id, t(i.creado_at)]));
  // Lo cargado a mano como recibido en una línea abierta que no se explica por esta app entró por otro lado: se resta.
  // En las que se cerraron después no se mira: «Recibido» marca todo aunque haya llegado menos.
  for (const [clave, ls] of porSku) {
    const deApp = items.filter((i) => i.clave === clave);
    let explicado = 0;
    for (const l of ls) {
      if (l.completa || !l.recibida) { l.aparte = 0; continue; }
      const app = deApp.filter((i) => cuando.get(i.ingreso_id) > l.desdeT).reduce((s, i) => s + i.cantidad, 0) - explicado;
      l.aparte = Math.min(l.pedida, Math.max(0, l.recibida - Math.max(0, app)));
      explicado += l.recibida - l.aparte;
    }
  }
  const resta = (l) => Math.max(0, l.pedida - (l.aparte || 0) - l.usado);

  const salida = [...ingresos].sort((a, b) => cuando.get(a.id) - cuando.get(b.id)).map((ing) => {
    const T = cuando.get(ing.id), filas = new Map();
    for (const i of items) {
      if (i.ingreso_id !== ing.id) continue;
      const k = i.clave || `#${i.id}`;
      const f = filas.get(k);
      if (f) { f.cantidad += i.cantidad; f.items.push(i); }
      else filas.set(k, { clave: i.clave, nombre: i.nombre, variante: i.variante, proveedor: i.proveedor, cantidad: i.cantidad, items: [i] });
    }
    for (const f of filas.values()) {
      const todas = f.clave ? porSku.get(f.clave) || [] : [];
      const abiertas = todas.filter((l) => l.desdeT <= T && l.cierraT > T);
      const enUnidades = abiertas.filter((l) => l.unidad !== 'bultos');
      f.lineas = enUnidades;
      f.ocs = [...new Map(abiertas.map((l) => [l.oc, { oc: l.oc, proveedor: l.proveedor, desde: l.desde }])).values()];
      f.despues = [...new Set(todas.filter((l) => l.desdeT > T).map((l) => l.oc))];
      f.esperado = null; f.dif = null;
      if (!f.clave) { f.estado = 'sin_sku'; continue; }
      if (!abiertas.length) { f.estado = 'no_pedido'; continue; }
      if (enUnidades.length < abiertas.length) { f.estado = 'bultos'; continue; }
      f.esperado = enUnidades.reduce((s, l) => s + resta(l), 0);
      f.dif = f.cantidad - f.esperado;
      f.estado = !f.dif ? 'ok' : !esMucho(f.dif, f.esperado) ? 'dif_chica' : f.dif > 0 ? 'de_mas' : 'de_menos';
      let queda = f.cantidad;
      for (const l of enUnidades) { const toma = Math.min(queda, resta(l)); l.usado += toma; queda -= toma; }
    }
    return { ...ing, filas: [...filas.values()] };
  });

  for (const ing of salida) {
    const T = cuando.get(ing.id), llegaron = new Set(ing.filas.map((f) => f.clave)), ocs = new Set();
    for (const f of ing.filas) {
      for (const l of f.lineas) ocs.add(l.oc);
      if (f.estado !== 'de_menos') continue;
      const falta = f.lineas.reduce((s, l) => s + resta(l), 0);
      if (!falta || !esMucho(falta, f.esperado)) f.estado = 'completado';
    }
    ing.faltan = lineas.filter((l) => ocs.has(l.oc) && !llegaron.has(l.clave) && l.unidad !== 'bultos')
      .map((l) => (porSku.get(l.clave) || []).find((x) => x.id === l.id))
      .filter((l) => l.cierraT === Infinity && l.desdeT <= T && resta(l) > 0)
      .map((l) => ({ oc: l.oc, clave: l.clave, nombre: l.nombre, unidades: resta(l) }));
    for (const f of ing.filas) delete f.lineas;
    ing.unidades = ing.filas.reduce((s, f) => s + f.cantidad, 0);
    ing.alertas = Object.fromEntries(ALERTAS.map((a) => [a, ing.filas.filter((f) => f.estado === a).length]));
    ing.totalAlertas = ALERTAS.reduce((s, a) => s + ing.alertas[a], 0);
  }
  return salida.reverse();
}
