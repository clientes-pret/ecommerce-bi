// Pasar productos a otro proveedor. Lo usan "Faltante por proveedor" y "Fechas de entrega".
import { sb, $, esc } from './app.js?v=20261204n';

const num = (n) => Number(n || 0).toLocaleString('es-AR');
const nombreDe = (f) => [f.nombre, f.color].filter(Boolean).join(' · ');
const textoPend = (r) => (r && r.pend_u + r.pend_b ? [r.pend_u ? `${num(r.pend_u)} u.` : '', r.pend_b ? `${num(r.pend_b)} bultos` : ''].filter(Boolean).join(' y ') : '—');

/**
 * filas: las de prov_saldo elegidas (pueden ser de varios proveedores). saldo: todas las filas, para avisar qué se reemplaza.
 * alTerminar(textoHTML) se llama cuando se guardó (o quedó a medias).
 */
export function dialogoMover({ filas, proveedores, saldo, alTerminar }) {
  const d = $('#dlg');
  const origenes = [...new Set(filas.map((f) => f.proveedor))];
  const sinPedido = filas.filter((f) => !(f.pend_u + f.pend_b)).length;
  const inicial = proveedores.find((p) => !origenes.includes(p)) || '';
  d.innerHTML = `<h2>Pasar a otro proveedor</h2><div class="cuerpo">
    <p>${filas.length === 1 ? `<b>${esc(nombreDe(filas[0]))}</b>` : `<b>${num(filas.length)} productos</b>`} de ${origenes.map(esc).join(', ')}.</p>
    <label for="dProv">Proveedor nuevo</label><select id="dProv">${proveedores.map((p) => `<option ${p === inicial ? 'selected' : ''}>${esc(p)}</option>`).join('')}<option value="__otro">Otro (escribir)…</option></select>
    <input id="dOtro" placeholder="Nombre del proveedor" aria-label="Nombre del proveedor" hidden style="margin-top:8px">
    <label style="display:flex;gap:10px;align-items:flex-start;font-weight:400"><input type="checkbox" class="sel" id="dAsignar" checked ${sinPedido ? 'disabled' : ''}>
      <span><b>De ahora en adelante, pedírselo al proveedor nuevo.</b><br><span class="muted small">${sinPedido ? `Hace falta porque ${sinPedido === 1 ? 'hay 1 producto que no tiene' : `hay ${num(sinPedido)} productos que no tienen`} nada pedido.` : 'Si lo destildás, solo se pasa lo que ya está pedido.'}</span></span></label>
    <div id="dPrev"></div><p class="err" id="dErr"></p></div>
    <div class="pie-d"><button class="btn" id="dNo">Volver</button><button class="btn primary" id="dSi">Pasar</button></div>`;
  const sel = $('#dProv'), otro = $('#dOtro');
  const destino = () => (sel.value === '__otro' ? otro.value.trim() : sel.value);
  const vista = () => {
    const p = destino();
    $('#dPrev').innerHTML = `<div class="scroll"><table><thead><tr><th scope="col">Producto</th><th scope="col">Hoy en</th><th scope="col" class="r">Pedido que se pasa</th><th scope="col" class="r">Ya pedido a ${esc(p || '…')} (se reemplaza)</th></tr></thead><tbody>${
      filas.map((f) => `<tr><td>${esc(nombreDe(f))}<div class="nota-fila">${esc(f.sku)}</div></td><td>${esc(f.proveedor)}</td><td class="n">${textoPend(f)}</td><td class="n">${f.proveedor === p ? 'ya es de este' : textoPend(saldo.find((x) => x.proveedor === p && x.sku === f.sku))}</td></tr>`).join('')}</tbody></table></div>`;
  };
  sel.onchange = () => { otro.hidden = sel.value !== '__otro'; vista(); };
  otro.oninput = vista;
  vista();
  $('#dNo').onclick = () => d.close();
  $('#dSi').onclick = async () => {
    const p = destino(), mover = filas.filter((f) => f.proveedor !== p);
    $('#dErr').textContent = '';
    if (!p) { $('#dErr').textContent = 'Elegí el proveedor'; return; }
    if (!mover.length) { $('#dErr').textContent = 'Elegí un proveedor distinto'; return; }
    $('#dSi').disabled = true;
    const ocs = new Set(); let hechos = 0, fallo = null;
    for (const origen of [...new Set(mover.map((f) => f.proveedor))]) {
      const skus = mover.filter((f) => f.proveedor === origen).map((f) => f.sku);
      const { data, error } = await sb.rpc('prov_mover', { p_origen: origen, p_destino: p, p_skus: skus, p_asignar: $('#dAsignar').checked });
      if (error) { fallo = `${origen}: ${error.message}`; break; }
      hechos += skus.length; (data?.ocs || []).forEach((o) => ocs.add(o));
    }
    if (fallo && !hechos) { $('#dErr').textContent = fallo; $('#dSi').disabled = false; return; }
    d.close();
    const links = [...ocs].map((o) => `<a href="ordenes.html?id=${o}">OC ${o}</a>`).join(', ');
    await alTerminar(`${num(hechos)} ${hechos === 1 ? 'producto pasó' : 'productos pasaron'} a <a href="pendientes.html?p=${encodeURIComponent(p)}">${esc(p)}</a>${links ? ` (${links})` : ''}.${fallo ? ` <b>No se pudo con el resto — ${esc(fallo)}</b>` : ''}`);
  };
  d.showModal();
}
