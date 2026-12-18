// Pruebas de las cuentas de las estrategias de precio.  Correr:  deno test reposicion/tests/precios_calc_test.js
import { CONFIG_BASE, calcularProducto, calcularVariante, grupoMedida, factor, peorMedio, problema, redondearArriba, referenciaML, roiObjetivo, resumirProducto } from '../dashboard/marketing/precios-calc.js';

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

// ── Referencia Mercado Libre ────────────────────────────────────────────────────────────────────────────────────
const ML_CFG = { ...SIN_EXTRAS, referencia: 'ml', ml_pct: 5, roi_min: 15, off_pct: 20, redondeo: 100 };
const HOY = new Date().toISOString();

Deno.test('ML: la de referencia es 12 cuotas, si no 6, si no 3; sin cuotas o con datos viejos, ninguna', () => {
  igual(referenciaML({ c3: 30000, c6: 40000, c12: 50000, clasica_tachado: 45000, visto_at: HOY }), { tarjeta: 50000, tipo: '12', tachado: 45000 });
  igual(referenciaML({ c3: 30000, c6: 40000, visto_at: HOY }).tipo, '6');
  igual(referenciaML({ c3: 30000, visto_at: HOY }).tipo, '3');
  igual(referenciaML({ clasica: 20000, clasica_tachado: 25000, visto_at: HOY }), null);
  igual(referenciaML({ c6: 40000, visto_at: new Date(Date.now() - 4 * 86400e3).toISOString() }), null);
});

Deno.test('ML: tarjeta 5 % debajo de la de cuotas y tachado 5 % debajo del tachado de la Clásica', () => {
  // Blackout 210x140 (18/12/2026): 6 cuotas $42.262, Clásica tachada $42.764, costo bajo para que no frene el piso.
  const r = calcularVariante({ costo: 10000, precio: 44700, promo: 38300, ml: { c3: 32694, c6: 42262, clasica_tachado: 42764, visto_at: HOY } }, ML_CFG, MEDIOS, 'rojo');
  igual(r.usaML, true); igual(r.mlTipo, '6');
  igual(r.final, 40100);                               // 42.262 × 0,95 = 40.148,9 → hacia abajo 40.100
  igual(r.lista, 40600);                               // 42.764 × 0,95 = 40.625,8 → 40.600
  igual(r.mlNoLlega, false);
  if (r.mlVsTarjeta > -5) throw new Error('no quedó 5 % debajo');
});

Deno.test('ML: si el tachado de la Clásica queda abajo del precio con tarjeta, se muestra el % OFF de la estrategia', () => {
  const r = calcularVariante({ costo: 10000, precio: 44700, ml: { c12: 60000, clasica_tachado: 42000, visto_at: HOY } }, ML_CFG, MEDIOS, 'rojo');
  igual(r.final, 57000);                               // 60.000 × 0,95
  igual(r.lista, 71300);                               // 57.000 ÷ 0,8 = 71.250 → 71.300
});

Deno.test('ML: nunca baja de la ganancia mínima en el peor caso', () => {
  const r = calcularVariante({ costo: 30000, precio: 44700, ml: { c6: 40000, clasica_tachado: 50000, visto_at: HOY } }, ML_CFG, MEDIOS, 'killer');
  igual(r.mlNoLlega, true);
  if (r.roiNuevo < 15 - 1e-9) throw new Error('quedó abajo del mínimo');
  if (r.final <= 38000) throw new Error('debió quedar arriba del objetivo');
});

Deno.test('ML: sin publicación en cuotas se calcula por costo como cualquier estrategia', () => {
  const a = calcularVariante({ costo: 20000, precio: 50000, ml: { clasica: 30000, visto_at: HOY } }, { ...ML_CFG, decide: 'minimo' }, MEDIOS, 'killer');
  const b = calcularVariante({ costo: 20000, precio: 50000 }, { ...SIN_EXTRAS, decide: 'minimo', roi_min: 15 }, MEDIOS, 'killer');
  igual(a.usaML, false); igual(a.final, b.final); igual(a.lista, b.lista);
});

// ── Precio unificado por medida (18/12/2026) ──────────────────────────────────────────────────────────────────────
Deno.test('medida: todo lo que no es color', () => {
  igual(grupoMedida(['Azul', '150 x 250 cm'], ['Color', 'Plaza/Medida/Talle']), '150 x 250 cm');
  igual(grupoMedida(['Queen', 'Gris', '600 H'], ['Plazas', 'Modelo/Color', 'Hilos/Grs']), 'Queen / 600 H');
  igual(grupoMedida(['Rojo'], ['Color']), '');
  igual(grupoMedida(['Flores', 'Grande'], ['Diseño', 'Tamaño']), 'Grande');
});

Deno.test('unificado: los colores de la misma medida quedan al precio más bajo; cada medida con el suyo', () => {
  const cfg = { ...SIN_EXTRAS, decide: 'minimo', roi_min: 15 };
  const vs = [
    { id: 1, medida: 'Queen', costo: 20000, precio: 50000, promo: 40000 },   // da 33.400
    { id: 2, medida: 'Queen', costo: 19000, precio: 50000, promo: 40000 },   // da menos: manda esta
    { id: 3, medida: 'King', costo: 30000, precio: 70000, promo: null },
    { id: 4, medida: 'Queen', costo: 0, precio: 50000, promo: 40000 },       // sin costo: no se toca
  ];
  const f = calcularProducto(vs, cfg, MEDIOS, 'rojo');
  const solo2 = calcularVariante(vs[1], cfg, MEDIOS, 'rojo'), solo3 = calcularVariante(vs[2], cfg, MEDIOS, 'rojo');
  igual([f[0].r.final, f[0].r.lista], [solo2.final, solo2.lista]);
  igual([f[1].r.final, f[1].r.lista], [solo2.final, solo2.lista]);
  igual(f[0].r.unificado, true);
  if (!(f[0].r.roiNuevo < 15)) throw new Error('la de costo más alto debía quedar debajo de la ganancia buscada');
  igual(f[2].r.final, solo3.final);
  igual(f[3].r.motivo, 'sin costo');
  const res = resumirProducto(vs, cfg, MEDIOS, 'rojo');
  igual([res.unificado, res.bajoObjetivo], [true, 1]);
});

Deno.test('unificado: sin medida conocida (catálogo viejo) no se agrupa', () => {
  const cfg = { ...SIN_EXTRAS, decide: 'minimo' };
  const f = calcularProducto([{ costo: 20000, precio: 50000 }, { costo: 10000, precio: 50000 }], cfg, MEDIOS, 'rojo');
  if (f[0].r.final === f[1].r.final) throw new Error('no debía unificar');
});

Deno.test('unificado con Mercado Libre: toma el más bajo y avisa si queda debajo del mínimo', () => {
  const ml = (c6) => ({ c6, clasica_tachado: c6 * 1.2, visto_at: HOY });
  const f = calcularProducto([{ medida: '', costo: 10000, precio: 44700, ml: ml(42262) }, { medida: '', costo: 26000, precio: 44700, ml: ml(40000) }], ML_CFG, MEDIOS, 'rojo');
  igual(f[0].r.final, f[1].r.final);
  igual(f[1].r.final, calcularVariante({ costo: 10000, precio: 44700, ml: ml(42262) }, ML_CFG, MEDIOS, 'rojo').final);
  igual(f[1].r.mlNoLlega, true);
});

Deno.test('unificado: nunca a pérdida; si el más bajo hace perder a un color, sube lo justo', () => {
  const cfg = { ...SIN_EXTRAS, decide: 'minimo', roi_min: 15 };
  const f = calcularProducto([{ medida: '', costo: 6342, precio: 25300 }, { medida: '', costo: 12855, precio: 51200 }], cfg, MEDIOS, 'rojo');
  igual(f[0].r.final, f[1].r.final);
  if (f[1].r.gananciaNueva < 0) throw new Error('quedó a pérdida');
  if (f[1].r.roiNuevo >= 15) throw new Error('debía quedar debajo de la mínima pero sin perder');
  igual(f[1].r.final, redondearArriba(12855 / peorMedio(MEDIOS, cfg).f, 100));
  if (!(f[1].r.lista > f[1].r.final)) throw new Error('debía mantener el % OFF');
});
