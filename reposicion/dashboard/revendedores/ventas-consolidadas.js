// reposicion/dashboard/revendedores/ventas-consolidadas.js — «Ventas por revendedor»: el mismo bloque para
// el Dashboard (dashboard.html) y para la vista de solo lectura (consolidado.html). No cambia nada: solo muestra.
// `resumen` = { revendedores, ventas, pagos, titulos, config: { modo }, recibido? } o { error }. `recibido` (opcional) =
// Map id de línea → recibido_ml; sin él no se muestran «Recibido de ML» ni «Ganancia». `estado` = { revSel, gran, per? }.
import { $, $$, esc, peso0, num } from './app.js';
import { adeudadoPorPeriodo, agrupar, CUENTAN, diaAR, etiquetaMes, etiquetaSemana, mesDe, saldo, semanaDe, semanaDeDia, totales } from './admin-lib.js';

// Pedido del usuario (19/11/2026): filtrar revendedor por revendedor y ver, por semana o por mes, cuántas ventas
// lleva, a qué precio vendió y qué costo mayorista le tiene que pagar a Pret a Home. Cuentas en admin-lib.js; 12 meses.
// 14/12/2026: igual que «Mi cuenta» del revendedor — Recibido de ML (estimado), Ganancia del revendedor con su
// rentabilidad (ganancia ÷ vendido), lo adeudado dentro de la tabla (al cierre de cada período, siempre sobre toda la
// historia) y un selector de período que cambia tarjetas y tabla, nunca lo adeudado.

const sumar = (dia, n) => { const d = new Date(dia + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const fechaL = (dia) => dia.split('-').reverse().join('/');
const pct = (n) => `${n.toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;
const adeudoTxt = (n) => (n < 0 ? `${peso0(-n)} a favor` : peso0(n));
const hoyAR = () => diaAR(new Date().toISOString());

const PERIODOS = {
  todo: 'Todo', mes: 'Este mes', mesPasado: 'Mes pasado', d30: 'Últimos 30 días', elegir: 'Elegir fechas',
};
function rango(per, primera) {
  const hoy = hoyAR(), ini = hoy.slice(0, 8) + '01';
  if (per.modo === 'mes') return [ini, hoy];
  if (per.modo === 'mesPasado') { const fin = sumar(ini, -1); return [fin.slice(0, 8) + '01', fin]; }
  if (per.modo === 'd30') return [sumar(hoy, -29), hoy];
  if (per.modo === 'elegir') return per.desde <= per.hasta ? [per.desde, per.hasta] : [per.hasta, per.desde];
  return [primera, hoy];
}

export function pintarVentas(box, resumen, estado) {
  if (!resumen || resumen.error) { box.innerHTML = `<section class="card"><p class="err" style="margin:0">No pude cargar las ventas: ${esc(resumen?.error?.message || 'sin datos')}</p></section>`; return; }
  estado.per ??= { modo: 'todo', desde: sumar(hoyAR(), -29), hasta: hoyAR() };
  const per = estado.per, esTodo = per.modo === 'todo';
  // Lo recibido de ML llega como Map aparte (Dashboard) o dentro de cada línea (rev-ventas, vista de solo lectura).
  const revs = resumen.revendedores, conRecibido = resumen.recibido instanceof Map || resumen.ventas.some((l) => 'recibido_ml' in l);
  const todas = resumen.ventas.filter((l) => !estado.revSel || String(l.revendedor_id) === estado.revSel)
    .map((l) => (resumen.recibido instanceof Map ? { ...l, recibido_ml: resumen.recibido.get(l.id) ?? null } : l));
  const pagos = resumen.pagos.filter((p) => !estado.revSel || String(p.revendedor_id) === estado.revSel);
  const primera = todas.filter((l) => CUENTAN.has(l.estado)).map((l) => diaAR(l.creado_at)).sort()[0] || hoyAR();
  const [desde, hasta] = rango(per, primera);
  const dentro = (dia) => esTodo || (dia >= desde && dia <= hasta);
  const lineas = todas.filter((l) => dentro(diaAR(l.creado_at)));
  const t = totales(lineas), s = saldo(todas, pagos), prueba = resumen.config?.modo !== 'real';
  const enVivo = (revs || []).filter((r) => r.estado === 'activo' && r.sincroniza_stock && !r.solo_publicaciones).map((r) => r.nickname);
  const mes = estado.gran === 'mes';
  const clave = mes ? (l) => mesDe(l.creado_at) : (l) => semanaDe(l.creado_at);
  const claveVenta = mes ? mesDe : semanaDe, clavePago = mes ? (dia) => dia.slice(0, 7) : semanaDeDia;
  const adeudado = adeudadoPorPeriodo(todas, pagos, claveVenta, clavePago);
  const pagadoEn = new Map();
  for (const p of pagos) if (dentro(p.fecha)) { const k = clavePago(p.fecha); pagadoEn.set(k, (pagadoEn.get(k) || 0) + (Number(p.monto) || 0)); }
  const pagadoPer = [...pagadoEn.values()].reduce((a, b) => a + b, 0);
  const filas = agrupar(lineas, clave).slice(0, mes ? 12 : 16);
  const etq = mes ? etiquetaMes : (k) => 'Semana del ' + etiquetaSemana(k);
  const prom = (v, u) => (u ? peso0(v / u) : '—');
  const productos = agrupar(lineas, (l) => l.sku).filter((p) => p.unidades).sort((a, b) => b.unidades - a.unidades);
  // Lo recibido de ML llega un rato después de la venta: nunca se muestra un total incompleto sin decirlo.
  const recibido = (x) => (x.ventas && x.sinRecibido && !x.recibido ? '—' : peso0(x.recibido));
  const faltan = (x) => (x.sinRecibido ? `falta el dato de ${x.sinRecibido} ${x.sinRecibido === 1 ? 'venta' : 'ventas'}` : '');
  const sinDato = t.ventas && t.sinRecibido && !t.recibido;
  const ganancia = t.recibido - t.costo, rentab = t.vendido ? (ganancia / t.vendido) * 100 : null;
  const cols = 8 + (conRecibido ? 1 : 0);

  box.innerHTML = `<section class="card tabla"><div class="cab"><div><h2>Ventas por revendedor</h2><span class="muted">últimos 12 meses${prueba ? (enVivo.length ? ` · en vivo: ${esc(enVivo.join(', '))}; el resto, ventas simuladas` : ' · modo prueba: ventas simuladas') : ''}</span></div>
    <div class="row wrapRow filtros">
      <select id="vRev" aria-label="Revendedor"><option value="">Todos los revendedores</option>${revs.map((r) => `<option value="${r.id}" ${String(r.id) === estado.revSel ? 'selected' : ''}>${esc(r.nickname || 'ID ' + r.id)}</option>`).join('')}</select>
      <div class="seg gris" role="group" aria-label="Agrupar por">${[['semana', 'Por semana'], ['mes', 'Por mes']].map(([k, x]) => `<button type="button" data-g="${k}" aria-pressed="${k === estado.gran}">${x}</button>`).join('')}</div>
    </div></div>
    <div class="vc-per"><div class="seg" role="group" aria-label="Período">${Object.entries(PERIODOS).map(([k, x]) => `<button type="button" data-per="${k}" aria-pressed="${k === per.modo}">${x}</button>`).join('')}</div>
      ${per.modo === 'elegir' ? `<span class="vc-fechas"><label>Desde <input type="date" id="vDesde" value="${per.desde}" max="${hoyAR()}"></label><label>Hasta <input type="date" id="vHasta" value="${per.hasta}" max="${hoyAR()}"></label></span>` : ''}
      <span class="vc-periodo"><span class="vc-periodo-l">Período</span> Del ${fechaL(desde)}${esTodo ? ' (primera venta)' : ''} al ${fechaL(hasta)}${hasta === hoyAR() ? ' (hoy)' : ''}</span></div>
    <div class="centro-comando compacto" style="padding:0 24px">
      <div class="cc-card"><div class="cc-label">Vendió por</div><div class="cc-valor num">${peso0(t.vendido)}</div><div class="cc-sub">${num.format(t.ventas)} ${t.ventas === 1 ? 'venta' : 'ventas'} · ${num.format(t.unidades)} unidades${t.canceladas ? ` · ${t.canceladas} canceladas` : ''}</div></div>
      ${conRecibido ? `<div class="cc-card"><div class="cc-label">Recibido de Mercado Libre</div><div class="cc-valor num">${recibido(t)}</div><div class="cc-sub">${faltan(t) || 'estimado de lo que le acredita, ya sin sus cargos'}</div></div>` : ''}
      <div class="cc-card"><div class="cc-label">Costo mayorista</div><div class="cc-valor num">${peso0(t.costo)}</div><div class="cc-sub">lo que te tiene que pagar${t.sinCosto ? ` · ${t.sinCosto} sin costo cargado` : ''}</div></div>
      ${conRecibido ? `<div class="cc-card ganancia ${!sinDato && ganancia < 0 ? 'pierde' : ''}"><div class="cc-label">Ganancia del revendedor</div><div class="cc-valor num">${sinDato || !t.ventas ? '—' : peso0(ganancia)}</div><div class="cc-sub">${sinDato || rentab == null ? 'recibido − costo' : `<span class="rentab" title="Ganancia ÷ lo que vendió">${pct(rentab)} <small>rentabilidad</small></span><span>sobre lo vendido</span>`}${t.sinRecibido && !sinDato ? `<span>${faltan(t)}</span>` : ''}</div></div>` : ''}
    </div>
    <div class="scroll"><table class="apilar vc-tabla" style="min-width:${conRecibido ? 940 : 820}px"><thead><tr><th scope="col">${mes ? 'Mes' : 'Semana'}</th><th scope="col" class="r">Ventas</th><th scope="col" class="r">Unidades</th><th scope="col" class="r">Vendió por</th>${conRecibido ? '<th scope="col" class="r">Recibido de ML<div class="muted small" style="font-weight:400">estimado</div></th>' : ''}<th scope="col" class="r">Costo mayorista<div class="muted small" style="font-weight:400">te paga</div></th><th scope="col" class="r" title="Pagos registrados en ese período">Pagado</th><th scope="col" class="r" title="Costo mayorista acumulado menos pagado acumulado hasta el cierre de ese período, desde la primera venta (no depende del período elegido)">Adeudado al cierre</th><th scope="col" class="r">Canceladas</th></tr></thead>
    <tbody>${filas.map((x) => `<tr><th scope="row" style="font-weight:500;white-space:nowrap">${etq(x.clave)}</th><td class="r num" data-label="Ventas">${x.ventas}</td><td class="r num" data-label="Unidades">${x.unidades}</td>
      <td class="r num" data-label="Vendió por">${peso0(x.vendido)}${x.unidades ? `<div class="muted small">${prom(x.vendido, x.unidades)} por u.</div>` : ''}</td>
      ${conRecibido ? `<td class="r num" data-label="Recibido de ML">${recibido(x)}${x.sinRecibido && x.recibido ? `<div class="muted small">${faltan(x)}</div>` : ''}</td>` : ''}
      <td class="r num" data-label="Costo mayorista" style="font-weight:600">${peso0(x.costo)}${x.sinCosto ? `<div class="small warn-t">${x.sinCosto} sin costo</div>` : ''}</td>
      <td class="r num" data-label="Pagado">${pagadoEn.get(x.clave) ? peso0(pagadoEn.get(x.clave)) : '—'}</td>
      <td class="r num" data-label="Adeudado al cierre">${adeudado.has(x.clave) ? adeudoTxt(adeudado.get(x.clave)) : '—'}</td><td class="r num" data-label="Canceladas">${x.canceladas || ''}</td></tr>`).join('')
      || `<tr><td colspan="${cols}" class="muted">${todas.length ? 'No hay ventas en este período.' : 'Todavía no hay ventas registradas.'}</td></tr>`}
      <tr style="font-weight:700;border-top:2px solid var(--line-strong)"><th scope="row">Total<div class="muted small" style="font-weight:400">${esTodo ? 'últimos 12 meses' : 'del período'}</div></th><td class="r num" data-label="Ventas">${t.ventas}</td><td class="r num" data-label="Unidades">${t.unidades}</td>
      <td class="r num" data-label="Vendió por">${peso0(t.vendido)}</td>${conRecibido ? `<td class="r num" data-label="Recibido de ML">${recibido(t)}</td>` : ''}<td class="r num" data-label="Costo mayorista">${peso0(t.costo)}</td>
      <td class="r num" data-label="Pagado">${pagadoPer ? peso0(pagadoPer) : '—'}</td>
      <td class="r num" data-label="Te debe hoy" style="color:var(--brand)" title="Lo que se debe hoy: costo mayorista ${peso0(s.costo)} − pagado ${peso0(s.pagado)}">${adeudoTxt(s.saldo)}<div class="muted small" style="font-weight:400">te debe hoy</div></td><td class="r num">${t.canceladas || ''}</td></tr></tbody></table></div>
    ${productos.length ? `<details style="padding:0 24px 16px"><summary class="small" style="margin:8px 0">Qué vendió y a qué precio (${productos.length} ${productos.length === 1 ? 'producto' : 'productos'})</summary>
      <div class="scroll"><table style="min-width:720px"><thead><tr><th scope="col">Producto</th><th scope="col" class="r">Unidades</th><th scope="col" class="r">Precio prom. de venta</th><th scope="col" class="r">Costo mayorista por unidad</th><th scope="col" class="r">Te paga</th></tr></thead>
      <tbody>${productos.map((p) => `<tr><th scope="row" style="font-weight:500">${esc(resumen.titulos[p.clave] || p.clave)}<div class="muted small">${esc(p.clave)}</div></th><td class="r num">${p.unidades}</td><td class="r num">${prom(p.vendido, p.unidades)}</td><td class="r num">${prom(p.costo, p.unidades)}</td><td class="r num" style="font-weight:600">${peso0(p.costo)}</td></tr>`).join('')}</tbody></table></div></details>` : ''}
  </section>`;
  const otraVez = () => pintarVentas(box, resumen, estado);
  $('#vRev', box).onchange = () => { estado.revSel = $('#vRev', box).value; otraVez(); };
  $$('[data-g]', box).forEach((b) => (b.onclick = () => { estado.gran = b.dataset.g; otraVez(); }));
  $$('[data-per]', box).forEach((b) => (b.onclick = () => { per.modo = b.dataset.per; otraVez(); }));
  for (const id of ['vDesde', 'vHasta']) { const el = $('#' + id, box); if (el) el.onchange = () => { per.desde = $('#vDesde', box).value || per.desde; per.hasta = $('#vHasta', box).value || per.hasta; otraVez(); }; }
}

// Estilos del bloque (los mismos de «Mi cuenta»): se agregan una sola vez a la página que lo use.
if (!document.getElementById('vc-estilo')) {
  const st = document.createElement('style');
  st.id = 'vc-estilo';
  st.textContent = `
    .vc-per { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; padding: 0 24px 14px; }
    .vc-per .seg button { padding: 7px 14px; min-height: 36px; font-size: 13px; }
    .vc-fechas { display: inline-flex; gap: 10px; flex-wrap: wrap; font-size: 13px; color: var(--muted); }
    .vc-fechas input { font: inherit; color: var(--ink); border: 1px solid var(--line); border-radius: 8px; padding: 6px 8px; margin-left: 4px; background: var(--card); }
    .vc-periodo { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; color: var(--ink-soft); }
    .vc-periodo-l { background: var(--brand-bg); color: var(--brand); font-weight: 600; border-radius: 999px; padding: 2px 9px; font-size: 12px; }
    @media (min-width: 761px) { table.vc-tabla th, table.vc-tabla td { padding-left: 10px; padding-right: 10px; } }
    .cc-card.ganancia { --g: var(--ok); --g-bg: var(--ok-bg); background: linear-gradient(180deg, #F6FBF8 0%, var(--card) 70%); border: 1px solid #BFE0CB; border-top: 3px solid var(--g); padding-top: 16px; }
    .cc-card.ganancia.pierde { --g: var(--bad); --g-bg: var(--bad-bg); background: linear-gradient(180deg, #FEF6F5 0%, var(--card) 70%); border-color: #F3C3BE; border-top-color: var(--g); }
    .cc-card.ganancia .cc-valor { color: var(--g); }
    .rentab { display: inline-flex; align-items: baseline; gap: 6px; background: var(--g-bg); color: var(--g); border-radius: 999px; padding: 3px 10px; font-weight: 700; font-size: 14px; font-variant-numeric: tabular-nums; }
    .rentab small { font-weight: 500; font-size: 12px; opacity: .85; }`;
  document.head.appendChild(st);
}
