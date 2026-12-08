// reposicion/dashboard/revendedores/ventas-consolidadas.js — «Ventas por revendedor»: el mismo bloque para
// el Dashboard (dashboard.html) y para la vista de solo lectura (consolidado.html). No cambia nada: solo muestra.
// `resumen` = { revendedores, ventas, pagos, titulos, config: { modo } } o { error }. `estado` = { revSel, gran }.
import { $, $$, esc, peso0, num } from './app.js';
import { agrupar, etiquetaMes, etiquetaSemana, mesDe, saldo, semanaDe, totales } from './admin-lib.js';

// Pedido del usuario (19/11/2026): filtrar revendedor por revendedor y ver, por semana o por mes, cuántas ventas
// lleva, a qué precio vendió y qué costo mayorista le tiene que pagar a Pret a Home. Cuentas en admin-lib.js;
// 12 meses. En modo prueba las ventas son simuladas.
export function pintarVentas(box, resumen, estado) {
  if (!resumen || resumen.error) { box.innerHTML = `<section class="card"><p class="err" style="margin:0">No pude cargar las ventas: ${esc(resumen?.error?.message || 'sin datos')}</p></section>`; return; }
  const revs = resumen.revendedores;
  const lineas = resumen.ventas.filter((l) => !estado.revSel || String(l.revendedor_id) === estado.revSel);
  const pagos = resumen.pagos.filter((p) => !estado.revSel || String(p.revendedor_id) === estado.revSel);
  const t = totales(lineas), s = saldo(lineas, pagos), prueba = resumen.config?.modo !== 'real';
  const enVivo = (resumen.revendedores || []).filter((r) => r.estado === 'activo' && r.sincroniza_stock && !r.solo_publicaciones).map((r) => r.nickname);
  const clave = estado.gran === 'mes' ? (l) => mesDe(l.creado_at) : (l) => semanaDe(l.creado_at);
  const filas = agrupar(lineas, clave).slice(0, estado.gran === 'mes' ? 12 : 16);
  const etq = estado.gran === 'mes' ? etiquetaMes : (k) => 'Semana del ' + etiquetaSemana(k);
  const prom = (v, u) => (u ? peso0(v / u) : '—');
  const productos = agrupar(lineas, (l) => l.sku).filter((p) => p.unidades).sort((a, b) => b.unidades - a.unidades);
  box.innerHTML = `<section class="card tabla"><div class="cab"><div><h2>Ventas por revendedor</h2><span class="muted">últimos 12 meses${prueba ? (enVivo.length ? ` · en vivo: ${esc(enVivo.join(', '))}; el resto, ventas simuladas` : ' · modo prueba: ventas simuladas') : ''}</span></div>
    <div class="row wrapRow filtros">
      <select id="vRev" aria-label="Revendedor"><option value="">Todos los revendedores</option>${revs.map((r) => `<option value="${r.id}" ${String(r.id) === estado.revSel ? 'selected' : ''}>${esc(r.nickname || 'ID ' + r.id)}</option>`).join('')}</select>
      <div class="seg gris" role="group" aria-label="Agrupar por">${[['semana', 'Por semana'], ['mes', 'Por mes']].map(([k, x]) => `<button type="button" data-g="${k}" aria-pressed="${k === estado.gran}">${x}</button>`).join('')}</div>
    </div></div>
    <div class="centro-comando compacto" style="padding:0 24px">
      <div class="cc-card"><div class="cc-label">Ventas</div><div class="cc-valor num">${num.format(t.ventas)}</div><div class="cc-sub">${num.format(t.unidades)} unidades${t.canceladas ? ` · ${t.canceladas} canceladas` : ''}</div></div>
      <div class="cc-card"><div class="cc-label">Vendió por</div><div class="cc-valor num">${peso0(t.vendido)}</div><div class="cc-sub">a su precio de venta · ${prom(t.vendido, t.unidades)} por unidad</div></div>
      <div class="cc-card"><div class="cc-label">Costo mayorista</div><div class="cc-valor num">${peso0(t.costo)}</div><div class="cc-sub">lo que te tiene que pagar${t.sinCosto ? ` · ${t.sinCosto} sin costo cargado` : ''}</div></div>
      <div class="cc-card ${s.saldo > 0 ? 'destacada' : ''}"><div class="cc-label">Te debe</div><div class="cc-valor num">${peso0(s.saldo)}</div><div class="cc-sub">pagó ${peso0(s.pagado)}</div></div>
    </div>
    <div class="scroll"><table class="apilar" style="min-width:820px"><thead><tr><th scope="col">${estado.gran === 'mes' ? 'Mes' : 'Semana'}</th><th scope="col" class="r">Ventas</th><th scope="col" class="r">Unidades</th><th scope="col" class="r">Vendió por</th><th scope="col" class="r">Precio prom. por unidad</th><th scope="col" class="r">Costo mayorista (te paga)</th><th scope="col" class="r">Canceladas</th></tr></thead>
    <tbody>${filas.map((x) => `<tr><th scope="row" style="font-weight:500">${etq(x.clave)}</th><td class="r num" data-label="Ventas">${x.ventas}</td><td class="r num" data-label="Unidades">${x.unidades}</td>
      <td class="r num" data-label="Vendió por">${peso0(x.vendido)}</td><td class="r num" data-label="Precio prom.">${prom(x.vendido, x.unidades)}</td>
      <td class="r num" data-label="Costo mayorista" style="font-weight:600">${peso0(x.costo)}${x.sinCosto ? `<div class="small warn-t">${x.sinCosto} sin costo</div>` : ''}</td><td class="r num" data-label="Canceladas">${x.canceladas || ''}</td></tr>`).join('')
      || '<tr><td colspan="7" class="muted">Todavía no hay ventas registradas.</td></tr>'}</tbody></table></div>
    ${productos.length ? `<details style="padding:0 24px 16px"><summary class="small" style="margin:8px 0">Qué vendió y a qué precio (${productos.length} ${productos.length === 1 ? 'producto' : 'productos'})</summary>
      <div class="scroll"><table style="min-width:720px"><thead><tr><th scope="col">Producto</th><th scope="col" class="r">Unidades</th><th scope="col" class="r">Precio prom. de venta</th><th scope="col" class="r">Costo mayorista por unidad</th><th scope="col" class="r">Te paga</th></tr></thead>
      <tbody>${productos.map((p) => `<tr><th scope="row" style="font-weight:500">${esc(resumen.titulos[p.clave] || p.clave)}<div class="muted small">${esc(p.clave)}</div></th><td class="r num">${p.unidades}</td><td class="r num">${prom(p.vendido, p.unidades)}</td><td class="r num">${prom(p.costo, p.unidades)}</td><td class="r num" style="font-weight:600">${peso0(p.costo)}</td></tr>`).join('')}</tbody></table></div></details>` : ''}
  </section>`;
  $('#vRev', box).onchange = () => { estado.revSel = $('#vRev', box).value; pintarVentas(box, resumen, estado); };
  $$('[data-g]', box).forEach((b) => (b.onclick = () => { estado.gran = b.dataset.g; pintarVentas(box, resumen, estado); }));
}
