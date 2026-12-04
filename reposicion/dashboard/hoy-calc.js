// Cuentas de la pantalla "Qué hacer hoy". Puras (sin DOM ni red) para poder probarlas:
//   deno test reposicion/tests/hoy_calc_test.js
// No hay fórmulas de reposición acá: las cantidades a pedir son las mismas a_reponer_* del tablero. Esto solo decide
// qué mostrar primero, con la demora de entrega de cada proveedor.

export const DEMORA_DEFECTO = 15;
export const SEMANA_EXTRA = 7;        // "pedir esta semana": se agota hasta una semana después de la demora
export const VENDE_POCO = 1;          // menos de 1 unidad por semana (entre depósito y Full)
export const FULL_CRITICO = 14;       // días de cobertura en Full a partir de los que hay que mover
export const TOPE_ENVIO_FULL = 1000;
export const DISPARO_MINIMO = 15;     // unidades en 7 días
export const DISPARO_VECES = 2;       // contra el promedio semanal de las 4 semanas anteriores
export const DISPARO_ALCANZA = 30;    // solo preocupa si a este ritmo el stock dura menos que esto

const DIA = 86400000;
const num = (v) => Number(v) || 0;
export const sumarDias = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DIA).toISOString().slice(0, 10);
export const diasEntre = (desde, hasta) => Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / DIA);
/** Fecha de Argentina (UTC-3) de un timestamp. */
export const fechaAR = (ts) => new Date(Date.parse(ts) - 3 * 3600000).toISOString().slice(0, 10);

/** Datos de un producto que usan todos los bloques. */
export function leer(p) {
  const stockDep = p.stock_deposito_hoy ?? p.stock_deposito;
  const dep = { stock: stockDep == null ? null : num(stockDep), vel: num(p.vel_diaria_deposito), vendido: num(p.vendido_deposito), pedir: num(p.a_reponer_deposito) };
  const full = { stock: num(p.stock_full_pret_hoy ?? p.stock_full_pret), vel: num(p.vel_diaria_full_pret), vendido: num(p.vendido_full_pret), pedir: num(p.a_reponer_full_pret) };
  // Mismo criterio que la base (vista prov_necesidad): lo de Full que entra en lo que sobra en depósito no se compra.
  const excedente = Math.max(0, Math.floor(num(dep.stock) - dep.vel * (num(p.coverage_days_usado) || 30)));
  const fullCompra = full.pedir > 0 && full.pedir <= excedente ? 0 : full.pedir;
  return {
    sku: p.sku, nombre: p.nombre || p.producto || p.sku, proveedor: p.proveedor || "Otros",
    dep, full, fullCompra,
    porSemana: (dep.vel + full.vel) * 7,
    ventaMes: num(p.revenue_60d) / 2,
    diasConStock: p.dias_activo == null ? null : num(p.dias_activo),
  };
}

const diasDe = (d) => (d.stock == null || d.vel <= 0 ? null : d.stock <= 0 ? 0 : Math.floor(d.stock / d.vel));
const minimo = (xs) => { const v = xs.filter((x) => x != null); return v.length ? Math.min(...v) : null; };

/** Cuándo se queda sin stock algo que hay que COMPRAR, y dónde. Full cuenta solo si no se cubre desde depósito
 * (aDep/aFull: si se miran solo los destinos con compra sugerida). */
function seCorta(p, mirarDep, mirarFull) {
  const dep = mirarDep ? diasDe(p.dep) : null, full = mirarFull ? diasDe(p.full) : null;
  const dias = minimo([dep, full]);
  return { dias, donde: dias == null ? null : dep === dias ? "Depósito" : "Full" };
}

/** Productos que cuentan hoy: activos, en temporada y con cálculo de los últimos 8 días. */
export function vigentes(productos, hoy) {
  return productos
    .filter((p) => !p.descontinuado && !p.fuera_de_temporada && p.fecha_corrida && diasEntre(fechaAR(p.fecha_corrida), hoy) <= 8)
    .map(leer);
}

/** Líneas pedidas y sin recibir. */
export function lineasAbiertas(pedidos) {
  const r = [];
  for (const o of pedidos) {
    if (!["enviado", "recibido_parcial"].includes(o.estado) || o.cancelado_at) continue;
    const fecha = fechaAR(o.vigente_desde || o.creado_at);
    for (const i of o.items || []) {
      if (i.recibido_completo) continue;
      const falta = num(i.cantidad_pedida) - num(i.cantidad_recibida);
      if (falta <= 0) continue;
      r.push({ item: i.id, oc: o.id, proveedor: o.proveedor, titulo: o.titulo_extra || "", fecha, unidad: o.unidad_medida || "unidades",
        sku: i.sku, nombre: i.nombre || i.sku, destino: i.destino, falta, revisado: i.revisado_at ? fechaAR(i.revisado_at) : null });
    }
  }
  return r;
}

const demoraDe = (plazos) => {
  const m = new Map((plazos || []).map((p) => [p.proveedor, num(p.dias)]));
  return (proveedor) => m.get(proveedor) || DEMORA_DEFECTO;
};

// ─── Pedir ──────────────────────────────────────────────────────────────────
export function bloquePedir(prods, abiertas, { hoy, plazos, pospuestos, incluirPocos = false }) {
  const demora = demoraDe(plazos), pausa = new Set((pospuestos || []).map((x) => x.clave));
  const conPedido = new Set(abiertas.map((l) => l.sku));
  const porProv = new Map();
  let pocos = 0;
  for (const p of prods) {
    const aDep = p.dep.stock == null ? 0 : p.dep.pedir;
    if (aDep + p.fullCompra <= 0 || conPedido.has(p.sku) || pausa.has(`pedir|${p.sku}`)) continue;
    const { dias, donde } = seCorta(p, aDep > 0, p.fullCompra > 0);
    const L = demora(p.proveedor);
    if (dias == null || dias > L + SEMANA_EXTRA) continue;
    if (p.porSemana < VENDE_POCO) { pocos++; if (!incluirPocos) continue; }
    const urgencia = dias === 0 ? "agotado" : dias <= L ? "ya" : "semana";
    if (!porProv.has(p.proveedor)) porProv.set(p.proveedor, []);
    porProv.get(p.proveedor).push({ ...p, aDep, aFull: p.fullCompra, total: aDep + p.fullCompra, dias, donde, urgencia });
  }
  const grupos = [...porProv].map(([proveedor, items]) => {
    const L = demora(proveedor);
    items.sort((a, b) => b.ventaMes - a.ventaMes || a.dias - b.dias);
    const menor = Math.min(...items.map((i) => i.dias));
    return {
      proveedor, demora: L, items,
      unidades: items.reduce((s, i) => s + i.total, 0),
      ventaMes: items.reduce((s, i) => s + i.ventaMes, 0),
      agotados: items.filter((i) => i.urgencia === "agotado").length,
      ya: items.filter((i) => i.urgencia === "ya").length,
      semana: items.filter((i) => i.urgencia === "semana").length,
      // Último día para pedir sin que se corte lo que todavía tiene stock. null = ya hay cosas que se van a cortar.
      antesDe: menor > L ? sumarDias(hoy, menor - L) : null,
    };
  });
  const sinProv = (g) => (g.proveedor === "Otros" ? 1 : 0);
  grupos.sort((a, b) => sinProv(a) - sinProv(b) || b.ventaMes - a.ventaMes);
  return { grupos, pocos };
}

// ─── Mover de depósito a Full ───────────────────────────────────────────────
// Criterio acordado el 16/10/2026: min(lo que le falta a Full, stock de depósito), primero lo que más vende en Full,
// y un envío lleva hasta 1.000 unidades.
export function bloqueMover(prods, { pospuestos }) {
  const pausa = new Set((pospuestos || []).map((x) => x.clave));
  const items = [];
  for (const p of prods) {
    if (p.full.pedir <= 0 || p.full.vel <= 0 || num(p.dep.stock) <= 0 || pausa.has(`mover|${p.sku}`)) continue;
    const dias = diasDe(p.full);
    if (dias == null || dias >= FULL_CRITICO) continue;
    const enviar = Math.min(p.full.pedir, p.dep.stock);
    items.push({ ...p, dias, enviar, quedaDep: p.dep.stock - enviar, depMes: Math.round(p.dep.vel * 30) });
  }
  items.sort((a, b) => b.full.vendido - a.full.vendido || a.dias - b.dias);
  let usado = 0;
  for (const i of items) {
    i.enEnvio = Math.min(i.enviar, TOPE_ENVIO_FULL - usado);
    usado += i.enEnvio;
  }
  return { items, unidades: items.reduce((s, i) => s + i.enviar, 0), primerEnvio: usado };
}

// ─── Faltante por proveedor ─────────────────────────────────────────────────
// Lo que falta comprar para la cobertura vigente, esté pedido o no (mismo criterio que la base: cada producto va al
// proveedor de su pedido abierto más nuevo y, si no tiene, al asignado).
export function faltantePorProveedor(prods, abiertas) {
  const dueno = new Map();
  for (const l of [...abiertas].sort((a, b) => a.fecha.localeCompare(b.fecha) || a.oc - b.oc)) dueno.set(l.sku, l.proveedor);
  const r = new Map();
  for (const p of prods) {
    const u = (p.dep.stock == null ? 0 : p.dep.pedir) + p.fullCompra;
    if (u <= 0) continue;
    const prov = dueno.get(p.sku) || p.proveedor;
    if (prov === "Otros") continue;
    const x = r.get(prov) || { unidades: 0, productos: 0 };
    x.unidades += u; x.productos++;
    r.set(prov, x);
  }
  return r;
}

// ─── Respuestas de proveedores y reclamos ───────────────────────────────────
export function bloqueProveedores(prods, abiertas, { hoy, plazos, pospuestos, respuestas }) {
  const demora = demoraDe(plazos), pausa = new Set((pospuestos || []).map((x) => x.clave));
  const porSku = new Map(prods.map((p) => [p.sku, p]));
  const resp = new Map((respuestas || []).map((r) => [`${r.proveedor}\u0000${r.sku}`, r]));
  const claves = new Map();
  for (const l of abiertas) {
    const k = `${l.proveedor}\u0000${l.sku}`;
    if (!claves.has(k)) claves.set(k, []);
    claves.get(k).push(l);
  }
  const contestaron = [], atrasos = new Map();
  for (const [k, lineas] of claves) {
    const { proveedor, sku } = lineas[0], p = porSku.get(sku);
    const desde = lineas.map((l) => l.fecha).sort()[0];
    const ultimoPedido = lineas.map((l) => l.fecha).sort().at(-1);
    let r = resp.get(k) || null;
    if (r && fechaAR(r.creado_at) < ultimoPedido) r = null; // contestó antes de que se actualizara el pedido
    // Con stock en depósito, un Full vacío se resuelve moviendo: no apura al proveedor.
    const { dias, donde } = p ? seCorta(p, true, p.fullCompra > 0) : { dias: null, donde: null };
    const base = {
      proveedor, sku, nombre: p?.nombre || lineas[0].nombre, desde, lineas, dias,
      falta: lineas.filter((l) => l.unidad !== "bultos").reduce((s, l) => s + l.falta, 0),
      bultos: lineas.filter((l) => l.unidad === "bultos").reduce((s, l) => s + l.falta, 0),
      ventaMes: p?.ventaMes || 0,
      donde,
      seAgota: !!p && p.porSemana >= VENDE_POCO && dias != null && dias <= SEMANA_EXTRA,
      respuesta: r,
    };
    if (r?.no_entrega) { contestaron.push({ ...base, tipo: "no_tiene" }); continue; }
    if (r?.fecha_entrega && r.fecha_entrega >= hoy) {
      const tarde = dias != null && sumarDias(hoy, dias) < r.fecha_entrega;
      contestaron.push({ ...base, tipo: "fecha", tarde });
      continue;
    }
    const L = demora(proveedor);
    const incumplio = !!r?.fecha_entrega;
    const revisado = lineas.every((l) => l.revisado && diasEntre(l.revisado, hoy) < L);
    if (!incumplio && (diasEntre(desde, hoy) <= L || revisado)) continue;
    if (!atrasos.has(proveedor)) atrasos.set(proveedor, []);
    atrasos.get(proveedor).push({ ...base, incumplio });
  }
  contestaron.sort((a, b) => (a.tipo === "no_tiene" ? 0 : 1) - (b.tipo === "no_tiene" ? 0 : 1) || (b.tarde ? 1 : 0) - (a.tarde ? 1 : 0) || b.ventaMes - a.ventaMes);
  const reclamar = [...atrasos].filter(([proveedor]) => !pausa.has(`reclamar|${proveedor}`)).map(([proveedor, items]) => {
    items.sort((a, b) => (b.seAgota ? 1 : 0) - (a.seAgota ? 1 : 0) || b.ventaMes - a.ventaMes);
    const ocs = new Map();
    for (const i of items) for (const l of i.lineas) {
      if (!ocs.has(l.oc)) ocs.set(l.oc, { oc: l.oc, titulo: l.titulo, fecha: l.fecha, items: [], skus: new Set(), unidades: 0, bultos: 0 });
      const o = ocs.get(l.oc);
      o.items.push(l.item); o.skus.add(l.sku);
      if (l.unidad === "bultos") o.bultos += l.falta; else o.unidades += l.falta;
    }
    return {
      proveedor, demora: demora(proveedor), items,
      ocs: [...ocs.values()].sort((a, b) => a.fecha.localeCompare(b.fecha) || a.oc - b.oc),
      urgentes: items.filter((i) => i.seAgota),
      ventaUrgente: items.filter((i) => i.seAgota).reduce((s, i) => s + i.ventaMes, 0),
      desde: items.map((i) => i.desde).sort()[0],
    };
  }).sort((a, b) => b.ventaUrgente - a.ventaUrgente || b.items.length - a.items.length);
  return { contestaron, reclamar };
}

// ─── Se disparó ─────────────────────────────────────────────────────────────
export function bloqueDisparo(prods, abiertas, ventas, { pospuestos }) {
  const pausa = new Set((pospuestos || []).map((x) => x.clave));
  const porSku = new Map(prods.map((p) => [p.sku, p]));
  const pedido = new Map();
  for (const l of abiertas) if (l.unidad !== "bultos") pedido.set(l.sku, (pedido.get(l.sku) || 0) + l.falta);
  const items = [];
  let conStock = 0;
  for (const v of ventas || []) {
    const p = porSku.get(v.sku);
    if (!p || pausa.has(`disparo|${v.sku}`)) continue;
    const antes = num(v.u28) / 4;
    if (v.u7 < DISPARO_MINIMO || v.u7 < DISPARO_VECES * Math.max(antes, 1)) continue;
    const stock = Math.max(0, num(p.dep.stock)) + Math.max(0, p.full.stock);
    const alcanza = Math.floor(stock / (v.u7 / 7));
    if (alcanza >= DISPARO_ALCANZA) { conStock++; continue; }
    items.push({ ...p, u7: v.u7, antes, stock, alcanza, pedido: pedido.get(v.sku) || 0 });
  }
  items.sort((a, b) => a.alcanza - b.alcanza || b.u7 - a.u7);
  return { items, conStock };
}
