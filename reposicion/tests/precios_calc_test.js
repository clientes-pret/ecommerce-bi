// Pruebas de las cuentas de las estrategias de precio.  Correr:  deno test reposicion/tests/precios_calc_test.js
import { CONFIG_BASE, calcularVariante, factor, peorMedio, problema, redondearArriba, roiObjetivo, resumirProducto } from '../dashboard/marketing/precios-calc.js';

const igual = (a, b, msg = '') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg} esperaba ${JSON.stringify(b)} y dio ${JSON.stringify(a)}`); };
const cerca = (a, b, tol = 0.01) => { if (Math.abs(a - b) > tol) throw new Error(`esperaba ~${b} y dio ${a}`); };

const MEDIOS = [{ medio: 'Transferencia', cuotas: 1, pct: 1.34 }, { medio: 'Tarjeta de crédito', cuotas: 6, pct: 16.95 },
  { medio: 'Tarjeta de crédito', cuotas: 12, pct: 27.09 }];
const SIN_EXTRAS = { ...CONFIG_BASE, impuestos_pct: 0, publicidad_pct: 0, tn_pct: 0, envio_pct: 0 };

Deno.test('sin otros costos, la transferencia con 30 % off es lo que menos deja', () => {
  const peor = peorMedio(MEDIOS, SIN_EXTRAS);
  igual(peor.m.medio, 'Transferencia');
  cerca(peor.f, 0.7 * (1 - 0.0134), 0.00001);
});

Deno.test('con impuestos y publicidad, 12 cuotas pasa a ser el peor caso', () => {
  const cfg = { ...SIN_EXTRAS, impuestos_pct: 6.2, publicidad_pct: 16 };
  igual(peorMedio(MEDIOS, cfg).m.cuotas, 12);
  cerca(factor(MEDIOS[0], cfg), 0.7 * (1 - 0.2354), 0.00001);
  cerca(factor(MEDIOS[2], cfg), 1 - 0.4929, 0.00001);
});

Deno.test('el precio promocional cumple la ganancia mínima en el peor caso y se redondea hacia arriba', () => {
  const r = calcularVariante({ costo: 20000, precio: 50000, promo: 40000 }, { ...SIN_EXTRAS, decide: 'minimo', roi_min: 15 }, MEDIOS, 'killer');
  igual(r.final, 33400);                              // 20.000 × 1,15 ÷ 0,69062 = 33.303 → 33.400
  if (r.roiNuevo < 15) throw new Error('quedó abajo del mínimo');
  igual(r.lista, 41800);                              // para mostrar 20 % OFF: 33.400 ÷ 0,8 = 41.750 → 41.800
  igual(r.finalActual, 40000);
  cerca(r.cambio, -16.5);
});

Deno.test('el semáforo decide el punto dentro del rango', () => {
  const cfg = { ...SIN_EXTRAS, roi_min: 10, roi_max: 60 };
  igual([roiObjetivo(cfg, 'killer'), roiObjetivo(cfg, 'potencial'), roiObjetivo(cfg, 'impulsar'), roiObjetivo(cfg, 'rojo'), roiObjetivo(cfg, 'sinstock')], [60, 30, 30, 10, 10]);
  igual(roiObjetivo({ ...cfg, decide: 'medio' }, 'rojo'), 35);
  igual(roiObjetivo({ ...cfg, decide: 'maximo' }, 'rojo'), 60);
});

Deno.test('precio de lista como costo × multiplicador; nunca por debajo del promocional', () => {
  const cfg = { ...SIN_EXTRAS, decide: 'minimo', lista_modo: 'mult', mult_lista: 3 };
  igual(calcularVariante({ costo: 20000, precio: 1, promo: null }, cfg, MEDIOS, 'rojo').lista, 60000);
  const r = calcularVariante({ costo: 20000, precio: 1, promo: null }, { ...cfg, mult_lista: 1 }, MEDIOS, 'rojo');
  igual([r.lista, r.promo, r.final], [33400, null, 33400]);   // sin descuento: solo precio de lista
});

Deno.test('sin costo no se calcula y los porcentajes imposibles avisan', () => {
  igual(calcularVariante({ costo: 0, precio: 100 }, CONFIG_BASE, MEDIOS, 'killer'), { motivo: 'sin costo' });
  if (!problema({ ...CONFIG_BASE, publicidad_pct: 80 }, MEDIOS)) throw new Error('debía avisar');
  if (!problema({ ...CONFIG_BASE, medios: [] }, MEDIOS)) throw new Error('debía pedir una forma de pago');
  if (!problema({ ...CONFIG_BASE, roi_min: 50, roi_max: 10 }, MEDIOS)) throw new Error('rango al revés');
});

Deno.test('redondeo sin saltos por decimales', () => {
  igual(redondearArriba(45400.0000001, 100), 45400);
  igual(redondearArriba(45401, 100), 45500);
  igual(redondearArriba(45401.2, 1), 45402);
});

Deno.test('resumen del producto pondera por stock', () => {
  const r = resumirProducto([{ costo: 10000, precio: 30000, promo: 25000, stock: 9 }, { costo: 20000, precio: 30000, promo: null, stock: 1 }, { costo: 0, precio: 1, stock: 5 }],
    { ...SIN_EXTRAS, decide: 'minimo' }, MEDIOS, 'killer');
  igual(r.sinCosto, 1);
  igual(r.final, [16700, 33400]);
  if (!(r.roiActual > 50)) throw new Error('debía pesar más la variante con 9 en stock');
  igual(r.pierdeHoy, false);
});

Deno.test('lista fija: queda el de la tienda y solo cambia el descuento; si no alcanza, sube sin descuento', () => {
  const cfg = { ...SIN_EXTRAS, lista_modo: 'actual', roi_min: 15, roi_max: 40 };
  const v = { costo: 20000, precio: 60000, promo: 48000 };
  const killer = calcularVariante(v, cfg, MEDIOS, 'killer'), dormida = calcularVariante(v, cfg, MEDIOS, 'rojo');
  igual([killer.lista, dormida.lista, killer.listaSube], [60000, 60000, false]);
  if (!(dormida.off > killer.off)) throw new Error('la dormida debía mostrar más descuento');
  const corta = calcularVariante({ costo: 20000, precio: 30000, promo: null }, cfg, MEDIOS, 'rojo');
  igual([corta.lista, corta.promo, corta.listaSube], [33400, null, true]);
  igual(calcularVariante({ costo: 20000, precio: 0 }, cfg, MEDIOS, 'rojo'), { motivo: 'sin precio publicado' });
});
