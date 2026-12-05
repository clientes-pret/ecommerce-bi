// chofer.js — la app del chofer: retiro en el depósito, recorrido, entrega y visita fallida.
// Todo lo que lee y escribe pasa por funciones de la base que solo tocan lo del chofer que ingresó.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../proveedores/config.js';
import * as camara from './camara.js';
import { MARCA, MOTIVOS, emailDe, llevaFoto, leerCodigo, esDeLaParada, ordenarPorCercania, mover, linkWhatsApp, linkMaps, linkWaze, dniValido, diaMes } from './chofer-lib.js';

const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { storageKey: 'chofer-auth' } });
const $ = (s, el = document) => el.querySelector(s), $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let rec = null, abierta = null, paso = 'ver', borrador = {}, instalador = null;

// ── Utilidades ──────────────────────────────────────────────────────────────
function aviso(texto, tipo = '') {
  const a = $('#aviso');
  a.textContent = texto; a.className = tipo; a.hidden = false;
  clearTimeout(a._t); a._t = setTimeout(() => (a.hidden = true), tipo === 'mal' ? 7000 : 3000);
}
const vibrar = (p) => { try { navigator.vibrate?.(p); } catch { /* sin vibración */ } };
const explicar = (e) => (/fetch|network|load failed/i.test(e.message || '') ? 'No hay señal. Probá de nuevo en un momento.' : e.message || String(e));
async function rpc(nombre, args) {
  const { data, error } = await sb.rpc(nombre, args);
  if (error) throw new Error(error.message);
  return data;
}
/** Ejecuta una acción de un botón sin permitir dos toques seguidos. */
async function conBoton(boton, fn) {
  if (boton.disabled) return;
  boton.disabled = true;
  $('#aviso').hidden = true;
  try { await fn(); } catch (e) { aviso(explicar(e), 'mal'); vibrar([80, 60, 80]); }
  boton.disabled = false;
}

// ── Ingreso ─────────────────────────────────────────────────────────────────
function ingreso(error = '') {
  rec = null; $('#salir').hidden = true; $('#quien').textContent = '';
  $('#app').innerHTML = `<h1>Reparto</h1><p class="gris">Ingresá con el usuario y la clave que te dieron.</p>
    <form id="f" class="tarjeta"><label for="u">Usuario</label><input id="u" autocomplete="username" autocapitalize="none" spellcheck="false" required>
    <label for="c">Clave</label><input id="c" type="password" autocomplete="current-password" required>
    <p class="mal-t" role="alert">${esc(error)}</p><button class="btn primario grande">Ingresar</button></form>${instalar()}`;
  engancharInstalar();
  $('#f').onsubmit = (e) => {
    e.preventDefault();
    conBoton(e.submitter, async () => {
      const { error: x } = await sb.auth.signInWithPassword({ email: emailDe($('#u').value), password: $('#c').value });
      if (x) throw new Error(/invalid|banned/i.test(x.message) ? 'Usuario o clave incorrectos, o el usuario está dado de baja.' : x.message);
      await cargar();
    });
  };
}

async function cargar() {
  try {
    rec = await rpc('logistica_mi_recorrido');
  } catch (e) {
    if (/sin permiso|jwt|not authenticated/i.test(e.message)) { await sb.auth.signOut({ scope: 'local' }); return ingreso('Este usuario no puede usar la app. Avisá en el depósito.'); }
    $('#app').innerHTML = `<div class="tarjeta"><p>${esc(explicar(e))}</p><button class="btn primario grande" id="re">Reintentar</button></div>`;
    $('#re').onclick = cargar;
    return;
  }
  $('#salir').hidden = false; $('#quien').textContent = rec.chofer;
  pintar();
}

// ── Instalación ─────────────────────────────────────────────────────────────
const instalada = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const esIPhone = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
function instalar() {
  if (instalada() || localStorage.getItem('chofer_instalar_oculto') || (!instalador && !esIPhone())) return '';
  return `<section class="tarjeta destacada" id="instalar"><h2>Instalá la app en tu celular</h2>
    ${instalador ? '<p>Queda como una app más, con su ícono.</p><button class="btn primario grande" id="instalarYa">Instalar</button>'
      : '<ol><li>Abrí esta página en <b>Safari</b>.</li><li>Tocá <b>Compartir</b> (el cuadrado con la flecha para arriba).</li><li>Elegí <b>Agregar a inicio</b> y después <b>Agregar</b>.</li></ol>'}
    <button class="plano oscuro" id="instalarNo">Ahora no</button></section>`;
}
function engancharInstalar() {
  $('#instalarNo')?.addEventListener('click', () => { localStorage.setItem('chofer_instalar_oculto', '1'); $('#instalar').remove(); });
  $('#instalarYa')?.addEventListener('click', async () => { await instalador.prompt(); instalador = null; $('#instalar')?.remove(); });
}
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); instalador = e; if (!abierta && $('#app') && !$('#instalar')) { $('#app').insertAdjacentHTML('beforeend', instalar()); engancharInstalar(); } });

// ── Pantallas ───────────────────────────────────────────────────────────────
function pintar() {
  if (!rec) return;
  const p = abierta && rec.paradas.find((x) => x.visita === abierta && !x.resultado);
  if (p) return pantallaParada(p);
  abierta = null;
  const s = rec.salida;
  if (!s) {
    $('#app').innerHTML = `<h1>Hola, ${esc(rec.chofer)}</h1><div class="tarjeta"><p class="grande-t">No tenés recorrido para hoy.</p>
      ${rec.proxima ? `<p class="gris">El próximo es del ${diaMes(rec.proxima)}.</p>` : ''}<button class="btn primario grande" id="re">Actualizar</button></div>${instalar()}`;
    $('#re').onclick = cargar;
  } else if (s.estado === 'armando') retiro();
  else if (s.estado === 'en_reparto') reparto();
  else final();
  engancharInstalar();
}

function retiro() {
  const todos = rec.paradas, listos = todos.filter((p) => p.escaneada).length;
  $('#app').innerHTML = `<h1>Retiro en el depósito</h1><p class="gris">Salida ${esc(rec.salida_hora || '')} · escaneá cada paquete antes de llevarlo.</p>
    ${avance(listos, todos.length, 'escaneados')}
    <button class="btn primario grande" id="escanear">Escanear paquetes</button>
    <ul class="lista">${todos.map((p) => `<li class="item ${p.escaneada ? 'hecho' : ''}"><span class="marca-i" aria-hidden="true">${p.escaneada ? '✓' : ''}</span>
      <span class="crece"><b>${esc(p.datos?.direccion || 'Sin dirección')}</b><small>${esc(p.zona || '')} · Venta ${esc(p.venta)} · ${MARCA[p.marca]}</small></span>
      <small>${p.escaneada ? 'Escaneado' : 'Falta'}</small></li>`).join('')}</ul>
    <button class="btn grande ${listos === todos.length ? 'primario' : ''}" id="irme" ${listos ? '' : 'disabled'}>Salir a repartir</button>
    <button class="plano oscuro" id="re">Actualizar</button>${instalar()}`;
  $('#re').onclick = cargar;
  $('#escanear').onclick = escanearRetiro;
  $('#irme').onclick = (e) => {
    const faltan = rec.paradas.filter((p) => !p.escaneada);
    if (faltan.length && !confirm(`Te faltan escanear ${faltan.length}: ${faltan.map((p) => p.venta).join(', ')}.\n\nSi salís ahora, no van en tu recorrido. ¿Salir igual?`)) return;
    conBoton(e.target, async () => {
      const ruta = ordenarPorCercania(rec.paradas.filter((p) => p.escaneada), rec.deposito);
      await rpc('logistica_salir', { p_salida: rec.salida.id, p_visitas: ruta.map((p) => p.visita) });
      aviso('¡Buen recorrido!', 'bien'); await cargar();
    });
  };
}

function escanearRetiro() {
  let ocupado = false;
  camara.abrir('Retiro: escaneá cada paquete', async (texto) => {
    if (ocupado) return;
    ocupado = true;
    try {
      const r = await rpc('logistica_retiro_escanear', { p_salida: rec.salida.id, p_codigo: leerCodigo(texto) });
      if (r.resultado === 'ajeno') {
        const que = { otro_chofer: `La venta ${r.venta} es de otro chofer. No la lleves.`, sin_asignar: `La venta ${r.venta} no está asignada a vos. No la lleves.` }[r.situacion] || 'Ese código no es de ningún paquete tuyo. No lo lleves.';
        camara.mensaje(que, 'mal'); vibrar([150, 80, 150]);
      } else {
        const p = rec.paradas.find((x) => x.visita === r.visita);
        if (p) p.escaneada = true; else rec = await rpc('logistica_mi_recorrido');
        const n = rec.paradas.filter((x) => x.escaneada).length;
        camara.mensaje(`${r.resultado === 'ok' ? '✓' : 'Ya estaba:'} venta ${r.venta} · ${n} de ${rec.paradas.length}`, 'bien');
        vibrar(60);
        if (n === rec.paradas.length) { camara.cerrar(); aviso('Están todos tus paquetes.', 'bien'); pintar(); }
      }
    } catch (e) { camara.mensaje(explicar(e), 'mal'); }
    ocupado = false;
  }, pintar);
}

const avance = (n, total, que) => `<div class="avance"><div><b>${n} de ${total}</b> ${que}</div><div class="barrita" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${n}"><i style="width:${total ? (100 * n) / total : 0}%"></i></div></div>`;

function reparto() {
  const pend = rec.paradas.filter((p) => !p.resultado), hechas = rec.paradas.filter((p) => p.resultado);
  const entregadas = hechas.filter((p) => p.resultado === 'entregado').length;
  $('#app').innerHTML = `<h1>Tu recorrido</h1>${avance(entregadas, rec.paradas.length, 'entregados')}
    <p class="gris">Tocá una parada para abrirla. Para cambiar el orden, arrastrala desde ≡.</p>
    <ol class="lista" id="ruta">${pend.map((p, i) => `<li class="item" data-v="${p.visita}">
      <button class="abrir"><span class="num">${i + 1}</span><span class="crece"><b>${esc(p.datos?.direccion || 'Sin dirección')}</b>
        <small>${esc([p.zona, p.datos?.comprador].filter(Boolean).join(' · '))}${p.intento > 1 ? ' · Reintento' : ''}</small></span></button>
      <button class="asa" aria-label="Mover la parada ${i + 1}. Con las flechas sube o baja.">≡</button></li>`).join('')}</ol>
    <button class="plano oscuro" id="cercania">Ordenar por cercanía</button> <button class="plano oscuro" id="re">Actualizar</button>
    ${hechas.length ? `<h2>Ya cargadas</h2><ul class="lista">${hechas.map(cargada).join('')}</ul>` : ''}${instalar()}`;
  $('#re').onclick = cargar;
  $('#cercania').onclick = () => guardarOrden(ordenarPorCercania(pend, rec.deposito));
  $$('#ruta .abrir').forEach((b) => (b.onclick = () => { abierta = Number(b.parentElement.dataset.v); paso = 'ver'; borrador = {}; history.pushState({ v: abierta }, ''); pintar(); scrollTo(0, 0); }));
  arrastrar(pend);
}
const cargada = (p) => `<li class="item ${p.resultado === 'entregado' ? 'hecho' : 'pendiente'}"><span class="marca-i" aria-hidden="true">${p.resultado === 'entregado' ? '✓' : '↺'}</span>
  <span class="crece"><b>Venta ${esc(p.venta)}</b><small>${esc([p.zona, p.resultado === 'entregado' ? 'Entregado' : `Para reintentar: ${MOTIVOS[p.motivo] || ''}`].filter(Boolean).join(' · '))}</small></span></li>`;

async function guardarOrden(pend) {
  const hechas = rec.paradas.filter((p) => p.resultado), antes = rec.paradas;
  rec.paradas = [...hechas, ...pend];
  pintar();
  try { await rpc('logistica_reordenar', { p_salida: rec.salida.id, p_visitas: rec.paradas.map((p) => p.visita) }); }
  catch (e) { rec.paradas = antes; pintar(); aviso(`No se guardó el orden. ${explicar(e)}`, 'mal'); }
}

function arrastrar(pend) {
  const ruta = $('#ruta');
  $$('.asa', ruta).forEach((asa) => {
    const li = asa.parentElement;
    const lugar = () => [...ruta.children].indexOf(li);
    asa.onkeydown = async (e) => {
      const d = { ArrowUp: -1, ArrowDown: 1 }[e.key];
      if (!d) return;
      e.preventDefault();
      const de = lugar(), id = li.dataset.v;
      if (de + d < 0 || de + d >= pend.length) return;
      await guardarOrden(mover(pend, de, de + d));
      $(`#ruta [data-v="${id}"] .asa`)?.focus();
    };
    asa.onpointerdown = (e) => {
      e.preventDefault();
      const de = lugar();
      li.classList.add('moviendo');
      // Se escucha en toda la ventana: al mover la parada dentro de la lista, el navegador suelta el asa.
      const seguir = (m) => {
        if (m.pointerId !== e.pointerId) return;
        if (m.clientY < 90) scrollBy(0, -12); else if (m.clientY > innerHeight - 90) scrollBy(0, 12);
        const otro = [...ruta.children].find((x) => { if (x === li) return false; const r = x.getBoundingClientRect(); return m.clientY >= r.top && m.clientY <= r.bottom; });
        if (!otro) return;
        const r = otro.getBoundingClientRect();
        ruta.insertBefore(li, m.clientY < r.top + r.height / 2 ? otro : otro.nextSibling);
      };
      const soltar = (m) => {
        if (m.pointerId !== e.pointerId) return;
        for (const [t, fn] of [['pointermove', seguir], ['pointerup', soltar], ['pointercancel', soltar]]) removeEventListener(t, fn);
        li.classList.remove('moviendo');
        const a = lugar();
        if (ruta.isConnected && a !== de) guardarOrden(mover(pend, de, a));
      };
      addEventListener('pointermove', seguir);
      addEventListener('pointerup', soltar);
      addEventListener('pointercancel', soltar);
    };
  });
}

function final() {
  const n = rec.paradas.filter((p) => p.resultado === 'entregado').length, f = rec.paradas.length - n;
  $('#app').innerHTML = `<h1>¡Recorrido completo!</h1>${avance(n, rec.paradas.length, 'entregados')}
    ${f ? `<div class="tarjeta destacada"><p class="grande-t">Devolvé al depósito ${f === 1 ? 'el paquete que no entregaste' : `los ${f} paquetes que no entregaste`}.</p></div>` : ''}
    <ul class="lista">${rec.paradas.map(cargada).join('')}</ul><button class="plano oscuro" id="re">Actualizar</button>`;
  $('#re').onclick = cargar;
}

// ── Una parada ──────────────────────────────────────────────────────────────
function pantallaParada(p) {
  const d = p.datos || {};
  const cab = `<button class="plano oscuro" id="volver">‹ Volver al recorrido</button>
    <h1>${esc(d.direccion || 'Sin dirección')}</h1>
    <p class="gris">${esc([d.localidad || p.zona, p.cp && `CP ${p.cp}`].filter(Boolean).join(' · '))}</p>
    ${d.indicaciones ? `<p class="nota">${esc(d.indicaciones)}</p>` : ''}
    <div class="tarjeta"><p class="grande-t">${esc(d.comprador || 'Sin nombre')}</p><p class="gris">Venta ${esc(p.venta)} · ${MARCA[p.marca]}${p.intento > 1 ? ' · Reintento' : ''}</p></div>`;
  const wa = linkWhatsApp(p, rec);
  let cuerpo;
  if (paso === 'ver') {
    cuerpo = `<div class="dos"><a class="btn" href="${esc(linkMaps(d))}" target="_blank" rel="noopener noreferrer">Google Maps</a><a class="btn" href="${esc(linkWaze(d))}" target="_blank" rel="noopener noreferrer">Waze</a></div>
      ${wa ? `<a class="btn grande wa" href="${esc(wa)}" target="_blank" rel="noopener noreferrer">Avisar por WhatsApp</a>` : '<p class="gris centro">Esta compra no tiene teléfono para WhatsApp.</p>'}
      <button class="btn primario grande" id="llegue">Llegué: escanear el paquete</button>
      <button class="btn grande" id="nopude">No pude entregar</button>`;
  } else if (paso === 'dni') {
    cuerpo = `<form id="entrega" class="tarjeta"><p class="bien-t">✓ Es el paquete correcto</p>
      <div class="eleccion" role="group" aria-label="Quién recibe"><button type="button" data-otro="0" aria-pressed="${!borrador.otro}">El comprador</button><button type="button" data-otro="1" aria-pressed="${!!borrador.otro}">Otra persona</button></div>
      ${borrador.otro ? `<label for="nombre">Nombre y apellido de quien recibe</label><input id="nombre" autocomplete="off" value="${esc(borrador.nombre || '')}" maxlength="80">` : ''}
      <label for="dni">DNI de quien recibe</label><input id="dni" inputmode="numeric" autocomplete="off" value="${esc(borrador.dni || '')}" maxlength="12">
      <button class="btn primario grande">Confirmar entrega</button></form>`;
  } else {
    const m = borrador.motivo;
    cuerpo = `<div class="tarjeta"><h2>¿Qué pasó?</h2><div class="motivos">${Object.entries(MOTIVOS).map(([k, t]) => `<button class="btn" data-m="${k}" aria-pressed="${m === k}">${t}</button>`).join('')}</div>
      ${m && llevaFoto(m) ? `<label class="btn grande foto">${borrador.foto ? 'Cambiar la foto' : 'Sacar foto del paquete frente al domicilio'}<input type="file" accept="image/*" capture="environment" id="foto" hidden></label>
        ${borrador.vista ? `<img class="previa" src="${borrador.vista}" alt="Foto sacada">` : ''}` : ''}
      ${m === 'otro' ? `<label for="nota">Contá brevemente qué pasó (sin datos de más)</label><textarea id="nota" rows="3" maxlength="200">${esc(borrador.nota || '')}</textarea>` : ''}
      ${m ? '<button class="btn primario grande" id="guardarFallo">Guardar visita fallida</button>' : ''}</div>`;
  }
  $('#app').innerHTML = cab + cuerpo;
  $('#volver').onclick = () => { if (paso === 'ver') history.back(); else { paso = 'ver'; pintar(); } };
  $('#llegue')?.addEventListener('click', () => camara.abrir(`Escaneá la venta ${p.venta}`, (texto) => {
    if (!esDeLaParada(p, texto)) { camara.mensaje('Ese paquete no es de esta parada.', 'mal'); vibrar([150, 80, 150]); return; }
    camara.cerrar(); vibrar(60); borrador = { codigo: leerCodigo(texto), otro: false }; paso = 'dni'; pintar();
  }));
  $('#nopude')?.addEventListener('click', () => { borrador = {}; paso = 'fallo'; pintar(); });
  $$('[data-otro]').forEach((b) => (b.onclick = () => { borrador.otro = b.dataset.otro === '1'; pintar(); }));
  $('#dni')?.addEventListener('input', (e) => (borrador.dni = e.target.value));
  $('#nombre')?.addEventListener('input', (e) => (borrador.nombre = e.target.value));
  $('#nota')?.addEventListener('input', (e) => (borrador.nota = e.target.value));
  $('#entrega')?.addEventListener('submit', (e) => {
    e.preventDefault();
    conBoton(e.submitter, async () => {
      if (borrador.otro && String(borrador.nombre || '').trim().length < 3) throw new Error('Escribí el nombre de quien recibe.');
      if (!dniValido(borrador.dni)) throw new Error('El DNI tiene que tener entre 7 y 9 números.');
      const r = await rpc('logistica_entregar', { p_visita: p.visita, p_codigo: borrador.codigo, p_dni: borrador.dni, p_otro: !!borrador.otro, p_nombre: borrador.otro ? borrador.nombre : null });
      festejar(); await listo(p, 'entregado', null, r.completa);
    });
  });
  $$('[data-m]').forEach((b) => (b.onclick = () => { borrador.motivo = b.dataset.m; pintar(); }));
  $('#foto')?.addEventListener('change', async (e) => {
    const archivo = e.target.files[0];
    if (!archivo) return;
    try {
      borrador.foto = await achicar(archivo); borrador.ruta = null;
      if (borrador.vista) URL.revokeObjectURL(borrador.vista);
      borrador.vista = URL.createObjectURL(borrador.foto); pintar();
    } catch { aviso('No pude procesar la foto. Probá de nuevo.', 'mal'); }
  });
  $('#guardarFallo')?.addEventListener('click', (e) => conBoton(e.target, async () => {
    const m = borrador.motivo;
    if (llevaFoto(m)) {
      if (!borrador.foto) throw new Error('Primero sacá la foto.');
      if (!borrador.ruta) {
        const ruta = `${rec.chofer_id}/${p.visita}-${crypto.getRandomValues(new Uint32Array(2)).join('').slice(0, 16).padEnd(8, '0')}.jpg`;
        e.target.textContent = 'Subiendo la foto…';
        const { error } = await sb.storage.from('logistica-fotos').upload(ruta, borrador.foto, { contentType: 'image/jpeg' });
        if (error) { e.target.textContent = 'Guardar visita fallida'; throw new Error(`No subió la foto. ${explicar(error)}`); }
        borrador.ruta = ruta;
      }
    }
    if (m === 'otro' && !String(borrador.nota || '').trim()) throw new Error('Contá brevemente qué pasó.');
    const r = await rpc('logistica_fallar', { p_visita: p.visita, p_motivo: m, p_nota: borrador.nota || null, p_foto: llevaFoto(m) ? borrador.ruta : null });
    aviso(r.devuelto ? 'Guardado. Este paquete vuelve al depósito y no se reintenta.' : 'Guardado. Queda para reintentar.');
    await listo(p, 'fallido', m, r.completa);
  }));
}

/** Marca la parada en el momento (sin esperar a volver a leer todo) y vuelve al recorrido. */
async function listo(p, resultado, motivo, completa) {
  Object.assign(p, { resultado, motivo, datos: null });
  if (completa) rec.salida.estado = 'cerrada';
  if (borrador.vista) URL.revokeObjectURL(borrador.vista);
  borrador = {}; abierta = null;
  if (history.state?.v) history.back();
  pintar(); scrollTo(0, 0);
  cargar();
}

function festejar() {
  vibrar([40, 50, 90]);
  const f = document.createElement('div');
  f.className = 'festejo';
  f.innerHTML = '<div><span>✓</span><b>Entrega confirmada</b></div>';
  document.body.append(f);
  setTimeout(() => f.remove(), 1100);
}

/** Achica la foto antes de subirla; de paso pierde los datos ocultos (ubicación incluida). */
async function achicar(archivo, max = 1280) {
  const bmp = await createImageBitmap(archivo);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('foto'))), 'image/jpeg', 0.72));
}

// ── Arranque ────────────────────────────────────────────────────────────────
addEventListener('popstate', () => { camara.cerrar(); abierta = history.state?.v || null; paso = 'ver'; borrador = {}; pintar(); });
$('#salir').onclick = async () => { if (confirm('¿Salir de tu usuario?')) { camara.cerrar(); await sb.auth.signOut({ scope: 'local' }); abierta = null; ingreso(); } };
// Al volver a la app (por ejemplo, desde el mapa) se actualiza el recorrido, sin pisar lo que se está cargando.
document.addEventListener('visibilitychange', () => { if (!document.hidden && rec && paso === 'ver' && $('#camara').hidden) cargar(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
const { data } = await sb.auth.getSession();
if (data.session) await cargar(); else ingreso();
