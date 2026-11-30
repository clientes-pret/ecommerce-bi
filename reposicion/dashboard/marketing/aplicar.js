// "Aplicar en la tienda": revisar con los datos que tiene Tienda Nube en ese momento, confirmar, cambiar los precios de a
// tandas y poder deshacerlo. Todo lo que escribe en la tienda pasa por la función marketing-api (ver su nucleo.ts).
import { sb, $, $$, esc, SUPABASE_URL, SUPABASE_ANON_KEY } from '../proveedores/app.js';
import { n0, pct, peso } from './mkt-lib.js';

const GRANDE = 10;                     // % de cambio a partir del cual se pide una confirmación aparte
const POR_TANDA_REVISAR = 100, POR_TANDA_APLICAR = 20, FILAS = 100;

export async function api(accion, cuerpo) {
  const { data } = await sb.auth.getSession();
  const r = await fetch(`${SUPABASE_URL}/functions/v1/marketing-api`, {
    method: 'POST', body: JSON.stringify({ accion, ...cuerpo }),
    headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${data.session?.access_token}` },
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) throw new Error(r.status === 404 ? 'La función que cambia precios todavía no está publicada.' : j?.error || j?.message || `Error ${r.status}`);
  return j;
}

// Ventana a pantalla completa. No se cierra sola mientras se está escribiendo en la tienda.
function ventana(titulo) {
  const el = document.createElement('div');
  el.className = 'mk-modal';
  el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', titulo);
  el.innerHTML = `<div class="mk-modal-caja"><div class="mk-modal-cab"><h2>${esc(titulo)}</h2><button type="button" class="btn sm" data-cerrar>Cerrar</button></div><div class="mk-modal-cuerpo"></div></div>`;
  document.body.appendChild(el);
  document.body.style.overflow = 'hidden';
  let alCerrar = null, ocupada = false;
  const salir = (e) => { e.preventDefault(); e.returnValue = ''; };
  const cerrar = () => { if (ocupada) return; el.remove(); document.body.style.overflow = ''; alCerrar?.(); };
  $('[data-cerrar]', el).onclick = cerrar;
  return {
    el, cuerpo: $('.mk-modal-cuerpo', el), cerrar,
    ocupar(si) { ocupada = si; $('[data-cerrar]', el).disabled = si; si ? addEventListener('beforeunload', salir) : removeEventListener('beforeunload', salir); },
    alCerrar(fn) { alCerrar = fn; },
  };
}
const barra = (hechos, total, texto) => `<p style="margin:0 0 8px">${texto}</p><div class="mk-progreso" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${hechos}"><i style="width:${total ? Math.round(hechos / total * 100) : 0}%"></i></div><p class="muted small">${n0(hechos)} de ${n0(total)}</p>`;
const signo = (v) => (v == null ? '—' : (v > 0.05 ? '+' : '') + pct(v, 1));
const chipRoi = (v, min) => (v == null ? '—' : `<span class="chip ${v < 0 ? 'bad' : v < min - 0.05 ? 'warn' : 'ok'}">${pct(v, 0)}</span>`);
const precios = (lista, promo) => `<b>${peso(promo ?? lista)}</b>${promo == null ? '' : ` <span class="muted tachado">${peso(lista)}</span>`}`;

// productos: [{product_id, color}]  ·  estrategia: {id, nombre, config}  ·  alTerminar: se llama al cerrar si cambió algo.
export async function abrirAplicacion({ estrategia, productos, alTerminar }) {
  const v = ventana(`Aplicar «${estrategia.nombre}» en la tienda`);
  let revisados = [], faltan = 0;
  try {
    for (let i = 0; i < productos.length; i += POR_TANDA_REVISAR) {
      if (!v.el.isConnected) return;
      v.cuerpo.innerHTML = barra(i, productos.length, 'Leyendo los precios y costos de hoy en Tienda Nube… (todavía no se cambia nada)');
      const r = await api('revisar', { estrategia_id: estrategia.id, productos: productos.slice(i, i + POR_TANDA_REVISAR) });
      revisados.push(...r.productos); faltan += r.faltan.length;
    }
  } catch (e) { v.cuerpo.innerHTML = `<div class="mk-aviso">No pude revisar los precios: ${esc(e.message)}</div><p class="muted">No se cambió nada en la tienda.</p>`; return; }
  if (v.el.isConnected) revision(v, estrategia, revisados, faltan, alTerminar);
}

function revision(v, estrategia, revisados, faltan, alTerminar) {
  const filas = revisados.flatMap((p) => p.variantes.map((x) => ({ ...x, product_id: p.product_id, producto: p.nombre, color: p.color, clave: `${p.product_id}-${x.id}` })));
  const cambian = filas.filter((f) => !f.motivo && f.cambia), iguales = filas.filter((f) => !f.motivo && !f.cambia).length, no = filas.filter((f) => f.motivo);
  const marcadas = new Set(cambian.map((f) => f.clave));
  const st = { pag: 0, grandes: false, ok1: false, ok2: false };
  const grande = (f) => f.cambio_pct != null && Math.abs(f.cambio_pct) > GRANDE;

  function pintar() {
    const elegidas = cambian.filter((f) => marcadas.has(f.clave)), nGrandes = elegidas.filter(grande).length;
    const suben = elegidas.filter((f) => f.cambio_pct > 0.05).length, bajan = elegidas.filter((f) => f.cambio_pct < -0.05).length;
    const vista = st.grandes ? cambian.filter(grande) : cambian, paginas = Math.max(1, Math.ceil(vista.length / FILAS));
    st.pag = Math.min(st.pag, paginas - 1);
    const motivos = [...no.reduce((m, f) => m.set(f.motivo, (m.get(f.motivo) || 0) + 1), new Map())].map(([k, n]) => `${n0(n)} ${k}`).join(' · ');
    const listo = elegidas.length && st.ok1 && (!nGrandes || st.ok2);
    const arriba = v.el.querySelector('.mk-modal-caja').scrollTop;
    v.cuerpo.innerHTML = `
    <div class="mk-kpis" style="margin-top:0">
      <div class="cc-card"><div class="cc-label">Precios que cambian</div><div class="cc-valor">${n0(elegidas.length)}</div><div class="cc-sub">${n0(suben)} suben · ${n0(bajan)} bajan al cliente</div></div>
      <div class="cc-card ${nGrandes ? 'alerta' : ''}"><div class="cc-label">Cambian más de ${GRANDE} %</div><div class="cc-valor">${n0(nGrandes)}</div><div class="cc-sub">revisalos antes de confirmar</div></div>
      <div class="cc-card"><div class="cc-label">Quedan igual</div><div class="cc-valor">${n0(iguales)}</div><div class="cc-sub">ya tienen ese precio</div></div>
      <div class="cc-card"><div class="cc-label">No se pueden cambiar</div><div class="cc-valor">${n0(no.length)}</div><div class="cc-sub">${esc(motivos) || 'ninguno'}${faltan ? ` · ${n0(faltan)} productos ya no están en la tienda` : ''}</div></div>
    </div>
    ${cambian.length ? `<div class="row between wrapRow" style="gap:10px;margin-bottom:6px"><label class="small"><input type="checkbox" id="soloG" ${st.grandes ? 'checked' : ''}> Ver solo los que cambian más de ${GRANDE} %</label><span class="muted small">Destildá lo que no quieras cambiar. Precio en negrita = lo que paga el cliente; tachado = lista.</span></div>
    <div class="mk-scroll"><table class="mk-chica"><thead><tr><th><input type="checkbox" id="todas" aria-label="Marcar todas" ${elegidas.length === cambian.length ? 'checked' : ''}></th><th>Producto</th><th class="r">Costo</th><th class="r">Hoy</th><th class="r">Nuevo</th><th class="r">Cambio</th><th class="r">Ganancia sobre costo<div class="muted small" style="font-weight:400">peor caso, hoy → nueva</div></th></tr></thead><tbody>${
      vista.slice(st.pag * FILAS, (st.pag + 1) * FILAS).map((f) => `<tr><td><input type="checkbox" data-f="${f.clave}" aria-label="Cambiar ${esc(f.producto)} ${esc(f.nombre)}" ${marcadas.has(f.clave) ? 'checked' : ''}></td>
        <td>${esc(f.producto)}<div class="muted small">${esc([f.nombre, f.sku].filter(Boolean).join(' · '))} · stock ${f.stock == null ? 'sin límite' : n0(f.stock)}</div></td><td class="r">${peso(f.costo)}</td>
        <td class="r">${precios(f.precio_antes, f.promo_antes)}</td><td class="r">${precios(f.lista, f.promo)}</td><td class="r"><span class="chip ${grande(f) ? 'warn' : ''}">${signo(f.cambio_pct)}</span></td>
        <td class="r">${chipRoi(f.roi_antes, estrategia.config.roi_min)} → ${chipRoi(f.roi_nuevo, estrategia.config.roi_min)}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">Ninguno cambia tanto.</td></tr>'}</tbody></table></div>
    ${paginas > 1 ? `<div class="mk-pie"><button type="button" class="btn sm" id="ant" ${st.pag ? '' : 'disabled'}>← Anterior</button><span>Página ${st.pag + 1} de ${paginas}</span><button type="button" class="btn sm" id="sig" ${st.pag < paginas - 1 ? '' : 'disabled'}>Siguiente →</button></div>` : ''}
    <div class="mk-confirmar">
      <label><input type="checkbox" id="ok1" ${st.ok1 ? 'checked' : ''}> Revisé la lista y quiero cambiar <b>${n0(elegidas.length)} precios en pretahome.com</b>. Se ven enseguida en la tienda.</label>
      ${nGrandes ? `<label><input type="checkbox" id="ok2" ${st.ok2 ? 'checked' : ''}> Entiendo que <b>${n0(nGrandes)}</b> cambian más de ${GRANDE} %.</label>` : ''}
      <button type="button" class="btn primary" id="si" ${listo ? '' : 'disabled'}>Sí, cambiar ${n0(elegidas.length)} precios en la tienda</button></div>`
      : '<p>No hay ningún precio para cambiar con esta estrategia.</p>'}`;
    v.el.querySelector('.mk-modal-caja').scrollTop = arriba;
    if (!cambian.length) return;
    // Si cambia la selección, las confirmaciones se vuelven a pedir.
    const otra = () => { st.ok1 = st.ok2 = false; pintar(); };
    $('#soloG', v.el).onchange = (e) => { st.grandes = e.target.checked; st.pag = 0; pintar(); };
    $('#todas', v.el).onchange = (e) => { cambian.forEach((f) => (e.target.checked ? marcadas.add(f.clave) : marcadas.delete(f.clave))); otra(); };
    $$('[data-f]', v.el).forEach((i) => { i.onchange = () => { i.checked ? marcadas.add(i.dataset.f) : marcadas.delete(i.dataset.f); otra(); }; });
    if ($('#ant', v.el)) { $('#ant', v.el).onclick = () => { st.pag -= 1; pintar(); }; $('#sig', v.el).onclick = () => { st.pag += 1; pintar(); }; }
    $('#ok1', v.el).onchange = (e) => { st.ok1 = e.target.checked; pintar(); };
    if ($('#ok2', v.el)) $('#ok2', v.el).onchange = (e) => { st.ok2 = e.target.checked; pintar(); };
    $('#si', v.el).onclick = () => escribir(v, estrategia, cambian.filter((f) => marcadas.has(f.clave)), alTerminar);
  }
  pintar();
}

async function escribir(v, estrategia, filas, alTerminar) {
  const lote = crypto.randomUUID(), resultados = [];
  let frenar = false, corte = '';
  v.ocupar(true);
  v.alCerrar(alTerminar);
  for (let i = 0; i < filas.length && !frenar; i += POR_TANDA_APLICAR) {
    v.cuerpo.innerHTML = barra(i, filas.length, 'Cambiando precios en la tienda… No cierres esta ventana.') + '<button type="button" class="btn" id="frenar">Frenar</button>';
    $('#frenar', v.el).onclick = (e) => { frenar = true; e.target.disabled = true; e.target.textContent = 'Frenando después de esta tanda…'; };
    const tanda = filas.slice(i, i + POR_TANDA_APLICAR);
    try {
      const r = await api('aplicar', { estrategia_id: estrategia.id, lote, cambios: tanda.map((f) => ({ product_id: f.product_id, color: f.color, variant_id: f.id, precio_antes: f.precio_antes, promo_antes: f.promo_antes, lista: f.lista, promo: f.promo })) });
      resultados.push(...r.resultados);
    } catch (e) { corte = e.message; break; }   // sin respuesta no se sabe qué quedó: se frena y se mira el historial
  }
  v.ocupar(false);
  const bien = resultados.filter((r) => r.ok).length, mal = resultados.filter((r) => !r.ok), sinHacer = filas.length - resultados.length;
  const nombre = new Map(filas.map((f) => [`${f.product_id}-${f.id}`, [f.producto, f.nombre].filter(Boolean).join(' · ')]));
  v.cuerpo.innerHTML = `
    <h3 style="margin:0 0 6px">${n0(bien)} ${bien === 1 ? 'precio cambiado' : 'precios cambiados'} en la tienda</h3>
    ${corte ? `<div class="mk-aviso">Se cortó: ${esc(corte)}. Puede que parte de la última tanda sí se haya cambiado: revisá «Últimos cambios en la tienda» en Estrategias.</div>` : ''}
    ${sinHacer ? `<p>${n0(sinHacer)} no se llegaron a cambiar.</p>` : ''}
    ${mal.length ? `<p><b>${n0(mal.length)} no se cambiaron:</b></p><ul class="mk-lista">${mal.slice(0, 50).map((r) => `<li>${esc(nombre.get(`${r.product_id}-${r.variant_id}`) || r.variant_id)}<div class="muted small">${esc(r.detalle || '')}</div></li>`).join('')}</ul>` : ''}
    <p class="muted small">Quedó registrado en el historial. La tabla de Marketing ya muestra los precios nuevos.</p>
    <div class="row wrapRow" style="gap:8px">${bien || corte ? '<button type="button" class="btn" id="deshacer">Deshacer este cambio</button>' : ''}<button type="button" class="btn primary" id="listo">Listo</button></div>`;
  $('#listo', v.el).onclick = v.cerrar;
  if ($('#deshacer', v.el)) confirmarDosVeces($('#deshacer', v.el), '¿Seguro? Vuelven los precios anteriores', () => deshacerEn(v, lote));
}

export function confirmarDosVeces(boton, pregunta, accion) {
  boton.onclick = () => { if (boton.dataset.seguro !== '1') { boton.dataset.seguro = '1'; boton.textContent = pregunta; return; } accion(); };
}

async function deshacerEn(v, lote) {
  const resultados = [];
  let total = null, corte = '';
  v.ocupar(true);
  try {
    for (;;) {
      v.cuerpo.innerHTML = barra(resultados.length, total ?? resultados.length + 1, 'Volviendo a los precios anteriores… No cierres esta ventana.');
      const r = await api('deshacer', { lote });
      resultados.push(...r.resultados);
      total ??= r.resultados.length + r.quedan;
      // Si una tanda no resolvió ninguno (todos fallaron), no insistir en círculo.
      if (!r.quedan || !r.resultados.some((x) => x.ok || !/^No se pudo/.test(x.detalle || ''))) break;
    }
  } catch (e) { corte = e.message; }
  v.ocupar(false);
  const bien = resultados.filter((r) => r.ok).length, mal = resultados.filter((r) => !r.ok);
  v.cuerpo.innerHTML = `<h3 style="margin:0 0 6px">${n0(bien)} ${bien === 1 ? 'precio volvió' : 'precios volvieron'} a como estaban</h3>
    ${corte ? `<div class="mk-aviso">Se cortó: ${esc(corte)}. Podés volver a tocar «Deshacer» en el historial.</div>` : ''}
    ${mal.length ? `<p><b>${n0(mal.length)} no se deshicieron:</b></p><ul class="mk-lista">${mal.slice(0, 50).map((r) => `<li>Variante ${esc(r.variant_id)}<div class="muted small">${esc(r.detalle || '')}</div></li>`).join('')}</ul>` : ''}
    <button type="button" class="btn primary" id="listo">Listo</button>`;
  $('#listo', v.el).onclick = v.cerrar;
}

export function abrirDeshacer({ lote, titulo, alTerminar }) {
  const v = ventana('Deshacer un cambio de precios');
  v.alCerrar(alTerminar);
  v.cuerpo.innerHTML = `<p>${esc(titulo)}</p><p class="muted small">Vuelven los precios que había antes. Los que se hayan cambiado de nuevo después se dejan como están.</p><button type="button" class="btn primary" id="si">Sí, volver a los precios anteriores</button>`;
  $('#si', v.el).onclick = () => deshacerEn(v, lote);
}
