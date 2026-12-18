// Cuentas de las estrategias de precio (sin red ni pantalla; pruebas en reposicion/tests/precios_calc_test.js).
//
// Para cada forma de pago:  cobrado = precio promocional × (1 − descuento de esa forma de pago)
//                           recibís = cobrado × (1 − comisión de Pago Nube − impuestos − publicidad − Tienda Nube − envío)
//                           ganancia = recibís − costo        ·        ganancia sobre el costo = ganancia ÷ costo
// El precio promocional se arma para que la forma de pago que MENOS deja (el peor caso) cumpla la ganancia buscada.
//
// Referencia «Mercado Libre» (config.referencia = 'ml'): el precio con tarjeta (promocional) queda ml_pct % debajo de la
// publicación en cuotas de ML del mismo SKU (12 cuotas; si no hay, 6; si no, 3) y el tachado ml_pct % debajo del tachado
// de la Clásica. Nunca baja de la ganancia mínima (roi_min) en el peor caso. Si el tachado queda por debajo del
// promocional, sube hasta mostrar off_pct % OFF. Sin publicación en cuotas (o con datos de ML viejos) se calcula por
// costo como cualquier estrategia. Los precios de ML salen de mkt_ml_precios (reposicion/mkt_ml_precios_sync.py).
//
// Precio unificado (18/12/2026, pedido del usuario): dentro de una publicación, las variantes de la misma medida (todo lo
// que no es color: plazas, medida, talle, tamaño, hilos) quedan al mismo precio, el MÁS BAJO que da la estrategia entre
// ellas (elección del usuario: los colores de costo más alto pueden quedar debajo de la ganancia buscada, y se ve en la
// fila), pero NUNCA a pérdida: si con ese precio algún color pierde plata en el peor caso, sube lo justo para que ninguno
// pierda (pisoSinPerdida). La medida de cada variante es `v.medida` (texto; la arma grupoMedida). Sin `medida` la variante no se agrupa.

export const PUNTO_SEMAFORO = { killer: 1, potencial: 0.4, impulsar: 0.4, rojo: 0 };

export const CONFIG_BASE = {
  roi_min: 15, roi_max: 40,                 // ganancia buscada sobre el costo, en %
  decide: 'semaforo',                       // semaforo | minimo | medio | maximo
  lista_modo: 'off', off_pct: 20,           // precio de lista: para mostrar X % OFF, 'mult' = costo × mult_lista, o 'actual' = no se toca
  mult_lista: 3,
  redondeo: 100,
  transfer_off: 30,                         // descuento extra pagando por transferencia, en %
  // Impuestos que NO vienen ya descontados en la comisión de Pago Nube: IIBB 5 % + créditos y débitos 1,2 % = 6,2 %, menos
  // ~0,5 % de retenciones de IIBB (IIBB y SIRTAC) que Pago Nube ya descuenta de cada venta y por eso están en su comisión real.
  impuestos_pct: 5.7, publicidad_pct: 0, tn_pct: 0, envio_pct: 0,
  medios: null,                             // claves de las formas de pago que se tienen en cuenta (null = todas)
  referencia: 'costo',                      // costo | ml (ver arriba)
  ml_pct: 5,                                // % por debajo de Mercado Libre
};

export const ML_DIAS_VIGENCIA = 3;          // precios de ML más viejos que esto no se usan (se calcula por costo)

// Precio de ML que manda para una variante: {tarjeta, tipo, tachado} o null. `m` = fila de mkt_ml_precios.
export function referenciaML(m, ahora = Date.now()) {
  if (!m) return null;
  if (m.visto_at && ahora - new Date(m.visto_at).getTime() > ML_DIAS_VIGENCIA * 86400e3) return null;
  const tipo = ['12', '6', '3'].find((o) => Number(m['c' + o]) > 0);
  if (!tipo) return null;
  return { tarjeta: Number(m['c' + tipo]), tipo, tachado: Number(m.clasica_tachado) > 0 ? Number(m.clasica_tachado) : null };
}

export const claveMedio = (m) => `${m.medio}|${m.cuotas}`;
export const nombreMedio = (m) => (m.medio === 'Transferencia' ? 'Transferencia'
  : /débito/i.test(m.medio) ? 'Débito' : m.cuotas > 1 ? `${m.cuotas} cuotas` : 'Crédito 1 pago');

export const mediosElegidos = (medios, cfg) => medios.filter((m) => !cfg.medios || cfg.medios.includes(claveMedio(m)));

// Qué parte del precio promocional te queda con esa forma de pago (antes de restar el costo).
export function factor(medio, cfg) {
  const desc = medio.medio === 'Transferencia' ? cfg.transfer_off / 100 : 0;
  const otros = (Number(medio.pct) + Number(cfg.impuestos_pct || 0) + Number(cfg.publicidad_pct || 0)
    + Number(cfg.tn_pct || 0) + Number(cfg.envio_pct || 0)) / 100;
  return (1 - desc) * (1 - otros);
}

export function peorMedio(medios, cfg) {
  let peor = null;
  for (const m of mediosElegidos(medios, cfg)) {
    const f = factor(m, cfg);
    if (!peor || f < peor.f) peor = { m, f };
  }
  return peor;
}

export function roiObjetivo(cfg, semaforo) {
  const punto = cfg.decide === 'minimo' ? 0 : cfg.decide === 'maximo' ? 1 : cfg.decide === 'medio' ? 0.5 : (PUNTO_SEMAFORO[semaforo] ?? 0);
  return Number(cfg.roi_min) + punto * (Number(cfg.roi_max) - Number(cfg.roi_min));
}

// Redondea hacia arriba (así nunca queda por debajo de la ganancia buscada). El margen de 1e-6 evita que
// 45.400,0000001 salte a 45.500 por decimales de la computadora.
export const redondearArriba = (v, paso) => { const p = Number(paso) > 0 ? Number(paso) : 1; return Math.ceil(v / p - 1e-6) * p; };
// Hacia abajo: para que el precio quede al menos ml_pct % por debajo de Mercado Libre.
export const redondearAbajo = (v, paso) => { const p = Number(paso) > 0 ? Number(paso) : 1; return Math.floor(v / p + 1e-6) * p; };

// Detalle de un precio promocional por forma de pago.
export function detalle(promo, costo, medios, cfg) {
  return mediosElegidos(medios, cfg).map((m) => {
    const cobrado = promo * (m.medio === 'Transferencia' ? 1 - cfg.transfer_off / 100 : 1);
    const recibis = promo * factor(m, cfg), ganancia = recibis - costo;
    return { clave: claveMedio(m), nombre: nombreMedio(m), cobrado, recibis, ganancia, roi: costo > 0 ? (ganancia / costo) * 100 : null };
  });
}

// Revisa que la estrategia se pueda calcular; devuelve el problema en palabras o null.
export function problema(cfg, medios) {
  if (!(Number(cfg.roi_max) >= Number(cfg.roi_min))) return 'La ganancia máxima tiene que ser igual o mayor que la mínima.';
  if (cfg.lista_modo === 'off' && !(Number(cfg.off_pct) >= 0 && Number(cfg.off_pct) < 90)) return 'El % OFF tiene que estar entre 0 y 89.';
  if (cfg.lista_modo === 'mult' && !(Number(cfg.mult_lista) > 0)) return 'El multiplicador de lista tiene que ser mayor que 0.';
  if (cfg.referencia === 'ml' && !(Number(cfg.ml_pct) >= 0 && Number(cfg.ml_pct) < 50)) return 'El % debajo de Mercado Libre tiene que estar entre 0 y 49.';
  if (cfg.referencia === 'ml' && !(Number(cfg.off_pct) >= 0 && Number(cfg.off_pct) < 90)) return 'El % OFF tiene que estar entre 0 y 89.';
  const peor = peorMedio(medios, cfg);
  if (!peor) return 'Elegí al menos una forma de pago.';
  if (!(peor.f > 0)) return 'Los porcentajes que se restan superan el 100 %: no hay precio que alcance.';
  return null;
}

// Atributos de Tienda Nube que son color (no separan precios): Color, Modelo/Color, Diseño.
export const esAtributoColor = (nombre) => /colou?r|dise[ñn]o|modelo/i.test(String(nombre || ''));
// Medida de una variante: sus valores que no son color, unidos ("2 1/2 Plazas (Queen) / 600 H"); '' si solo tiene color.
export function grupoMedida(valores, atributos) {
  return (valores || []).map((x, i) => (esAtributoColor(atributos?.[i]) ? null : String(x ?? '').trim())).filter((x) => x).join(' / ');
}

// Precio nuevo de una variante {costo, precio, promo}. Devuelve {motivo} si no se puede calcular.
// `forzado` = {final, lista}: usa ese precio (el unificado de su medida) en vez del que daría su propia cuenta.
export function calcularVariante(v, cfg, medios, semaforo, forzado = null) {
  const costo = Number(v.costo);
  if (!(costo > 0)) return { motivo: 'sin costo' };
  if (problema(cfg, medios)) return { motivo: 'estrategia incompleta' };
  const precioActual = Number(v.precio) || 0;
  const fija = cfg.lista_modo === 'actual';
  const peor = peorMedio(medios, cfg);
  const ml = cfg.referencia === 'ml' ? referenciaML(v.ml) : null;
  if (!ml && fija && !(precioActual > 0)) return { motivo: 'sin precio publicado' };
  let roi, promo, lista, listaCorta = false, mlInfo = null;
  if (ml) {
    const k = 1 - Number(cfg.ml_pct) / 100;
    const piso = redondearArriba((costo * (1 + Number(cfg.roi_min) / 100)) / peor.f, cfg.redondeo);
    const objetivo = redondearAbajo(ml.tarjeta * k, cfg.redondeo);
    promo = Math.max(objetivo, piso);
    const tachadoML = ml.tachado ? redondearAbajo(ml.tachado * k, cfg.redondeo) : null;
    lista = tachadoML && tachadoML > promo ? tachadoML : redondearArriba(promo / (1 - Number(cfg.off_pct) / 100), cfg.redondeo);
    roi = ((promo * peor.f - costo) / costo) * 100;
    mlInfo = { mlTarjeta: ml.tarjeta, mlTipo: ml.tipo, mlTachado: ml.tachado, mlObjetivo: objetivo, mlListaBase: tachadoML,
      mlNoLlega: piso > objetivo, mlVsTarjeta: (promo / ml.tarjeta - 1) * 100 };
  } else {
    roi = roiObjetivo(cfg, semaforo);
    promo = redondearArriba((costo * (1 + roi / 100)) / peor.f, cfg.redondeo);
    lista = fija ? precioActual : cfg.lista_modo === 'mult' ? redondearArriba(costo * Number(cfg.mult_lista), cfg.redondeo)
      : redondearArriba(promo / (1 - Number(cfg.off_pct) / 100), cfg.redondeo);
    // Si el de lista no alcanza para la ganancia buscada, sube hasta el precio necesario (sin descuento).
    listaCorta = lista < promo;
    if (listaCorta) lista = promo;
  }
  if (forzado) {
    promo = Number(forzado.final); lista = Math.max(Number(forzado.lista), promo); listaCorta = false;
    if (mlInfo) Object.assign(mlInfo, { mlNoLlega: ((promo * peor.f - costo) / costo) * 100 < Number(cfg.roi_min) - 1e-9, mlVsTarjeta: (promo / ml.tarjeta - 1) * 100 });
  }
  const actual = Number(v.promo) > 0 && Number(v.promo) < precioActual ? Number(v.promo) : precioActual;
  const roiDe = (p) => (p > 0 ? ((p * peor.f - costo) / costo) * 100 : null);
  const transfer = mediosElegidos(medios, cfg).find((m) => m.medio === 'Transferencia');
  const roiTransfer = (p) => (transfer && p > 0 ? ((p * factor(transfer, cfg) - costo) / costo) * 100 : null);
  return {
    costo, lista, listaSube: fija && listaCorta, promo: lista > promo ? promo : null, final: promo, off: lista > promo ? (1 - promo / lista) * 100 : 0,
    roiBuscado: roi, roiNuevo: roiDe(promo), roiActual: roiDe(actual), roiTransferNuevo: roiTransfer(promo), roiTransferActual: roiTransfer(actual),
    listaActual: precioActual, finalActual: actual, cambio: actual > 0 ? (promo / actual - 1) * 100 : null,
    peor: nombreMedio(peor.m), gananciaNueva: promo * peor.f - costo, gananciaActual: actual > 0 ? actual * peor.f - costo : null,
    usaML: !!ml, ...mlInfo, ...(forzado ? { unificado: true } : {}),
  };
}

// Precio más bajo con el que ninguna de esas variantes pierde plata en la forma de pago que menos deja.
export function pisoSinPerdida(variantes, cfg, medios) {
  const peor = peorMedio(medios, cfg);
  if (!peor || !(peor.f > 0)) return 0;
  return Math.max(0, ...variantes.map((v) => (Number(v.costo) > 0 ? redondearArriba(Number(v.costo) / peor.f, cfg.redondeo) : 0)));
}
// Precio de lista para un precio final que no salió de la cuenta de la variante (`base` = resultado de referencia).
export function listaPara(final, base, cfg) {
  const off = (v) => redondearArriba(v / (1 - Number(cfg.off_pct) / 100), cfg.redondeo);
  if (base?.usaML) return base.mlListaBase && base.mlListaBase > final ? base.mlListaBase : off(final);
  if (cfg.lista_modo === 'off') return off(final);
  return Math.max(Number(base?.lista) || 0, final);
}

// Calcula todas las variantes de una publicación y unifica el precio por medida (ver arriba): [{v, r}] en el mismo orden.
export function calcularProducto(variantes, cfg, medios, semaforo) {
  const filas = variantes.map((v) => ({ v, r: calcularVariante(v, cfg, medios, semaforo) }));
  const grupos = new Map();
  for (const x of filas) {
    if (x.r.motivo || x.v.medida == null) continue;
    const k = String(x.v.medida);
    if (!grupos.has(k)) grupos.set(k, []);
    grupos.get(k).push(x);
  }
  for (const g of grupos.values()) {
    if (g.length < 2) continue;
    const base = g.reduce((a, x) => (x.r.final < a.r.final || (x.r.final === a.r.final && x.r.lista < a.r.lista) ? x : a));
    const piso = pisoSinPerdida(g.map((x) => x.v), cfg, medios);
    const precio = base.r.final >= piso ? { final: base.r.final, lista: base.r.lista } : { final: piso, lista: listaPara(piso, base.r, cfg) };
    for (const x of g) {
      if (x.r.final === precio.final && x.r.lista === precio.lista) continue;
      x.r = calcularVariante(x.v, cfg, medios, semaforo, precio);
    }
  }
  return filas;
}

// Resumen de un producto (todas sus variantes): promedio ponderado por stock (si no hay stock, parejo).
export function resumirProducto(variantes, cfg, medios, semaforo) {
  const filas = calcularProducto(variantes, cfg, medios, semaforo);
  const ok = filas.filter((x) => !x.r.motivo);
  if (!ok.length) return { filas, motivo: filas[0]?.r.motivo || 'sin variantes' };
  const peso = (x) => Math.max(0, Number(x.v.stock) || 0);
  const total = ok.reduce((a, x) => a + peso(x), 0);
  const prom = (k) => { const l = ok.filter((x) => x.r[k] != null); const t = total > 0 ? l.reduce((a, x) => a + peso(x), 0) : l.length;
    return l.length && t > 0 ? l.reduce((a, x) => a + x.r[k] * (total > 0 ? peso(x) : 1), 0) / t : null; };
  const rango = (k) => { const l = ok.map((x) => x.r[k]); return [Math.min(...l), Math.max(...l)]; };
  return {
    filas, sinCosto: filas.length - ok.length,
    final: rango('final'), lista: rango('lista'), finalActual: rango('finalActual'), listaActual: rango('listaActual'),
    roiNuevo: prom('roiNuevo'), roiActual: prom('roiActual'), roiTransferNuevo: prom('roiTransferNuevo'), roiTransferActual: prom('roiTransferActual'),
    cambio: prom('cambio'), pierdeHoy: ok.some((x) => x.r.roiActual != null && x.r.roiActual < 0),
    unificado: ok.some((x) => x.r.unificado), bajoObjetivo: ok.filter((x) => x.r.unificado && x.r.roiNuevo < x.r.roiBuscado - 1e-9).length,
    usaML: ok.some((x) => x.r.usaML), sinML: ok.some((x) => !x.r.usaML), mlNoLlega: ok.some((x) => x.r.mlNoLlega),
  };
}
