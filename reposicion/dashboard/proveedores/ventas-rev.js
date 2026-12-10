// reposicion/dashboard/proveedores/ventas-rev.js — pestaña «Revendedores» del Scorecard. Sin imports: lo que usa de la
// pantalla llega por parámetro. Datos: rev_scorecard_dias (una fila por día y revendedor).
// Tests: deno test reposicion/tests/ventas_rev_test.js
//
// Rentabilidad = precio revendedor (lo que le cobramos) − nuestro costo; el % es sobre el precio revendedor. Lo que el
// revendedor le cobra a su cliente (`vendido`) se muestra pero no entra en esa cuenta.
// Rentabilidad CP = lo que queda ÷ costo de producto: misma base que «Rentab. CP» de Tienda Nube y Mercado Libre.

import { cpValor, cpTh, cpTarjeta } from './rentab-cp.js';

export function sumarRev(filas) {
  const t = { ordenes: 0, unidades: 0, vendido: 0, precio: 0, costo: 0, sinDato: 0 };
  for (const f of filas) {
    t.ordenes += Number(f.ordenes); t.unidades += Number(f.unidades); t.vendido += Number(f.vendido);
    t.precio += Number(f.precio); t.costo += Number(f.costo); t.sinDato += Number(f.sin_dato);
  }
  t.rent = t.precio - t.costo;
  t.pct = t.precio > 0 ? t.rent / t.precio : null;
  t.pctCP = t.costo > 0 ? t.rent / t.costo : null;
  return t;
}

export function porRevendedor(filas) {
  const m = new Map();
  for (const f of filas) { if (!m.has(f.revendedor_id)) m.set(f.revendedor_id, []); m.get(f.revendedor_id).push(f); }
  return [...m.values()].map((fs) => ({ id: fs[0].revendedor_id, nombre: fs[0].revendedor || 'ID ' + fs[0].revendedor_id, ...sumarRev(fs) }))
    .sort((a, b) => b.precio - a.precio);
}

const COLS = ['Órdenes', 'Unidades', 'Vendido por revendedores', 'Precio revendedor', 'Costo de producto', 'Rentabilidad $', 'Rentabilidad %'];

export function pintarRev(box, estado, h) {
  const { $, $$, esc, peso0, agruparSc, POR_PAGINA, hoy } = h;
  const datos = estado.datos;
  if (!datos.length) { box.innerHTML = '<div class="card"><p class="muted">Todavía no hay ventas de revendedores.</p></div>'; return; }
  const num = (v) => v.toLocaleString('es-AR');
  const pct = (p, t) => (p == null ? '—' : `<span style="font-weight:700;color:${t.rent >= 0 ? 'var(--ok)' : 'var(--warn)'}">${(p * 100).toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %</span>`);
  const valores = (t) => [num(t.ordenes), num(t.unidades), peso0(t.vendido), peso0(t.precio), peso0(t.costo),
    peso0(t.rent) + (t.sinDato ? `<div class="small muted" style="font-weight:400">${t.sinDato} sin precio o costo</div>` : ''), pct(t.pct, t)];
  const celdas = (t) => valores(t).map((v) => `<td class="r num" style="white-space:nowrap">${v}</td>`).join('') + `<td class="r num cp" style="white-space:nowrap">${cpValor(t.pctCP)}</td>`;
  const cab = (primera) => `<tr><th scope="col">${primera}</th>${COLS.map((c) => `<th scope="col" class="r">${c}</th>`).join('')}${cpTh()}</tr>`;
  const tarjeta = (titulo, t) => `<div class="sc-card"><h3>${titulo}</h3>${cpTarjeta(cpValor(t.pctCP))}<div class="sc-grid">${valores(t).map((v, i) => `<div><div class="l">${COLS[i]}</div><div class="v num">${v}</div></div>`).join('')}</div></div>`;

  const nombres = porRevendedor(datos).map((r) => [String(r.id), r.nombre]).sort((a, b) => a[1].localeCompare(b[1]));
  const mias = datos.filter((f) => !estado.quien || String(f.revendedor_id) === estado.quien);
  const dias = [...new Set(mias.map((f) => f.fecha))].sort().reverse();
  const periodos = agruparSc(dias, estado.gran, hoy), paginas = Math.max(1, Math.ceil(periodos.length / POR_PAGINA));
  estado.pag = Math.max(0, Math.min(estado.pag, paginas - 1));
  const visibles = periodos.slice(estado.pag * POR_PAGINA, (estado.pag + 1) * POR_PAGINA).map((p) => {
    const enP = new Set(p.dias);
    return [p.et, sumarRev(mias.filter((f) => enP.has(f.fecha)))];
  });

  // Tabla por revendedor: todo lo registrado o un mes.
  const meses = agruparSc([...new Set(datos.map((f) => f.fecha))].sort().reverse(), 'mes', hoy);
  const mes = meses.find((m) => m.dias[0].slice(0, 7) === estado.periodo);
  const delPeriodo = mes ? datos.filter((f) => f.fecha.slice(0, 7) === estado.periodo) : datos;
  const revs = porRevendedor(delPeriodo), total = sumarRev(delPeriodo);

  const unidad = { dia: 'días', semana: 'semanas', mes: 'meses', ml: 'períodos ML' }[estado.gran];
  box.innerHTML = `<section class="card tabla"><div class="cab"><div><h2>Scorecard de revendedores</h2><span class="muted">por día, semana (lunes a domingo), mes o período ML (del 11 al 10) · todavía no suma en Consolidado</span></div>
      <div class="row wrapRow" style="gap:8px">
        <select id="rvQuien" aria-label="Revendedor" style="width:auto"><option value="">Todos los revendedores</option>${nombres.map(([id, n]) => `<option value="${id}" ${id === estado.quien ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>
        <div class="seg" role="group" aria-label="Agrupar por">${[['dia', 'Día'], ['semana', 'Semana'], ['mes', 'Mes'], ['ml', 'Período ML']].map(([v, t]) => `<button type="button" data-rv-gran="${v}" aria-pressed="${estado.gran === v}">${t}</button>`).join('')}</div>
      </div></div>
    <div class="sc-tabla scroll"><table style="min-width:1100px"><thead>${cab({ dia: 'Fecha', semana: 'Semana', mes: 'Mes', ml: 'Período ML (11 al 10)' }[estado.gran])}</thead>
      <tbody>${visibles.map(([et, t]) => `<tr><th scope="row" class="num" style="white-space:nowrap;font-weight:500">${et}</th>${celdas(t)}</tr>`).join('')}</tbody></table></div>
    <div class="sc-cards">${visibles.map(([et, t]) => tarjeta(et, t)).join('')}</div>
    <div class="row between" style="padding:12px 16px 4px"><button class="btn sm" type="button" id="rvMas" ${estado.pag <= 0 ? 'disabled' : ''}>← Recientes</button>
      <span class="small muted">Pág. ${estado.pag + 1} de ${paginas} · ${periodos.length} ${unidad}</span>
      <button class="btn sm" type="button" id="rvMenos" ${estado.pag >= paginas - 1 ? 'disabled' : ''}>Antiguos →</button></div></section>
  <section class="card tabla"><div class="cab"><div><h2>Por revendedor</h2></div>
      <select id="rvPeriodo" aria-label="Período" style="width:auto"><option value="">Todo lo registrado</option>${meses.map((m) => { const k = m.dias[0].slice(0, 7); return `<option value="${k}" ${k === estado.periodo ? 'selected' : ''}>${m.et}</option>`; }).join('')}</select></div>
    <div class="sc-tabla scroll"><table style="min-width:1100px"><thead>${cab('Revendedor')}</thead>
      <tbody>${revs.map((r) => `<tr><th scope="row" style="font-weight:500">${esc(r.nombre)}</th>${celdas(r)}</tr>`).join('')}
      <tr style="font-weight:700"><th scope="row">Total</th>${celdas(total)}</tr></tbody></table></div>
    <div class="sc-cards">${revs.map((r) => tarjeta(esc(r.nombre), r)).join('')}${tarjeta('Total', total)}</div></section>
  <p class="muted small" style="line-height:1.6">Rentabilidad = precio revendedor (lo que le cobramos) − costo de producto; el % es sobre el precio revendedor. «Rentab. CP» es la misma ganancia sobre el costo de producto: se compara directo con «Rentab. CP» de Pret a Home y Casa Laván (lo que queda después de ads ÷ costo de productos). «Vendido por revendedores» es lo que ellos le cobraron a sus clientes y no entra en la rentabilidad. No incluye ventas canceladas. El precio revendedor es lo que corresponde cobrar, no lo ya pagado. Cada venta guarda su costo; las anteriores al 08/12/2026 tomaron el costo de ese día.</p>`;

  const redibujar = () => pintarRev(box, estado, h);
  $('#rvQuien', box).onchange = () => { estado.quien = $('#rvQuien', box).value; estado.pag = 0; redibujar(); };
  $('#rvPeriodo', box).onchange = () => { estado.periodo = $('#rvPeriodo', box).value; redibujar(); };
  $$('[data-rv-gran]', box).forEach((b) => (b.onclick = () => { estado.gran = b.dataset.rvGran; estado.pag = 0; redibujar(); }));
  $('#rvMas', box).onclick = () => { estado.pag -= 1; redibujar(); };
  $('#rvMenos', box).onclick = () => { estado.pag += 1; redibujar(); };
}
