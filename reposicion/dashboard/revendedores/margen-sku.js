// Margen mayorista propio por producto (8/12/2026, pedido del usuario). Sección de admin.html: se buscan productos, se
// tildan y se les pone un % distinto del general; vale para todos los revendedores (migración 20261208120000).
import { sb, $, $$, esc, peso0, num, parseMonto } from './app.js';

/** Lo que ve el revendedor: misma cuenta que rev_precio_mayorista_sku en la base. */
export const precioCon = (costo, margen) => (costo > 0 && margen != null ? Math.round(Number(costo) * (1 + Number(margen) / 100)) : null);

const pct = (v) => (v == null ? '—' : String(Number(v)).replace('.', ',') + ' %');
const plata = (v) => (v == null ? '—' : peso0(v));

export async function pintarMargenSku(box) {
  let filas = [], texto = '', pedido = 0;
  const marcados = new Set();
  box.innerHTML = `<h2 style="margin-top:0">Margen propio por producto</h2>
    <p class="muted small" style="margin-top:0">Para los productos que quieras cobrar con otro % sobre el costo. Vale para todos los revendedores (también los que tienen margen propio) y cuenta para las ventas nuevas.</p>
    <form id="msF" class="row wrapRow" style="gap:8px"><input id="msQ" placeholder="Buscar por SKU o nombre" aria-label="Buscar por SKU o nombre" style="flex:1;min-width:220px"><button class="btn primary">Buscar</button><button class="btn" type="button" id="msVer">Ver los que ya tienen</button></form>
    <p class="small" id="msInfo"></p>
    <div id="msTabla"></div>
    <div id="msAcciones" hidden><div class="row wrapRow" style="gap:8px;margin-top:10px;align-items:flex-end">
      <div style="width:150px"><label for="msPct" style="margin-top:0">Margen sobre costo (%)</label><input id="msPct" inputmode="decimal" placeholder="ej. 60"></div>
      <button class="btn primary" type="button" id="msAplicar">Aplicar a los tildados</button>
      <button class="btn" type="button" id="msQuitar">Volver al normal</button>
      </div><p class="small" id="msMsg"></p>`;

  const nuevo = () => { const t = $('#msPct', box).value.trim(); const v = t === '' ? null : parseMonto(t); return v != null && v >= 0 && v <= 500 ? v : null; };

  function pintar() {
    const m = nuevo();
    $('#msAcciones', box).hidden = !filas.length;
    $('#msTabla', box).innerHTML = !filas.length ? '' : `<div class="scroll" style="max-height:480px;overflow:auto"><table class="apilar" style="min-width:760px"><thead><tr>
      <th scope="col"><label style="margin:0"><input type="checkbox" id="msTodos" ${filas.every((f) => marcados.has(f.sku)) ? 'checked' : ''}> Producto</label></th><th scope="col" class="r">Tu costo</th><th scope="col" class="r">Margen</th><th scope="col" class="r">Hoy ven</th><th scope="col" class="r">Van a ver</th></tr></thead><tbody>${
      filas.map((f) => {
        const margen = f.margen_sku ?? f.margen_general;
        const va = marcados.has(f.sku) && m != null ? precioCon(f.costo, m) : null;
        return `<tr><th scope="row" class="tit"><label style="margin:0;display:flex;gap:8px;align-items:flex-start"><input type="checkbox" data-sku="${esc(f.sku)}" ${marcados.has(f.sku) ? 'checked' : ''}>
          <span><b>${esc(f.sku)}</b><div class="muted small">${esc([f.titulo, f.color, f.medida].filter(Boolean).join(' · '))}</div></span></label></th>
          <td class="r num" data-label="Tu costo">${f.costo > 0 ? peso0(f.costo) : '<span class="warn-t small">sin costo</span>'}</td>
          <td class="r num" data-label="Margen">${pct(margen)} <span class="muted small">${f.margen_sku != null ? 'propio' : 'general'}</span></td>
          <td class="r num" data-label="Hoy ven">${plata(precioCon(f.costo, margen))}</td>
          <td class="r num" data-label="Van a ver" style="font-weight:600">${plata(va)}</td></tr>`;
      }).join('')}</tbody></table></div>`;
  }

  async function buscar(q) {
    texto = q;
    const yo = ++pedido;
    $('#msInfo', box).className = 'small muted'; $('#msInfo', box).textContent = 'Buscando…';
    const { data, error } = await sb.rpc('rev_admin_margen_sku_listar', { p_texto: q });
    if (yo !== pedido) return;
    if (error) { filas = []; $('#msInfo', box).className = 'small err'; $('#msInfo', box).textContent = 'No pude cargar: ' + error.message; pintar(); return; }
    filas = data || [];
    marcados.clear();
    const total = Number(filas[0]?.total ?? 0);
    $('#msInfo', box).textContent = !filas.length ? (q ? 'Ningún producto coincide.' : 'Ningún producto tiene margen propio todavía: buscá uno para ponérselo.')
      : `${num.format(total)} ${total === 1 ? 'producto' : 'productos'}${q ? '' : ' con margen propio'}${total > filas.length ? ` (se muestran ${filas.length}: afiná la búsqueda)` : ''}. Los revendedores con margen propio ven otro precio en los que dicen «general».`;
    pintar();
  }

  async function guardar(margen) {
    const msg = $('#msMsg', box);
    const skus = [...marcados];
    if (!skus.length) { msg.className = 'small err'; msg.textContent = 'Tildá al menos un producto.'; return; }
    const { data, error } = await sb.rpc('rev_admin_margen_sku_guardar', { p_skus: skus, p_margen: margen });
    if (error) { msg.className = 'small err'; msg.textContent = error.message; return; }
    await buscar(texto);
    msg.className = 'small ok-t'; msg.textContent = `Guardado en ${num.format(data)} ${data === 1 ? 'producto' : 'productos'}.`;
  }

  $('#msF', box).onsubmit = (e) => { e.preventDefault(); $('#msMsg', box).textContent = ''; buscar($('#msQ', box).value.trim()); };
  $('#msVer', box).onclick = () => { $('#msQ', box).value = ''; $('#msMsg', box).textContent = ''; buscar(''); };
  $('#msPct', box).oninput = pintar;
  $('#msTabla', box).onchange = (e) => {
    if (e.target.id === 'msTodos') filas.forEach((f) => (e.target.checked ? marcados.add(f.sku) : marcados.delete(f.sku)));
    else if (e.target.dataset.sku) e.target.checked ? marcados.add(e.target.dataset.sku) : marcados.delete(e.target.dataset.sku);
    const y = $('#msTabla .scroll', box)?.scrollTop; pintar(); const s = $('#msTabla .scroll', box); if (s) s.scrollTop = y;
  };
  $('#msAplicar', box).onclick = () => {
    const m = nuevo();
    if (m == null) { const msg = $('#msMsg', box); msg.className = 'small err'; msg.textContent = 'Poné un margen entre 0 y 500 %.'; return; }
    guardar(m);
  };
  $('#msQuitar', box).onclick = () => guardar(null);
  await buscar('');
}
