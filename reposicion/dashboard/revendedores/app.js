// reposicion/dashboard/revendedores/app.js — helpers del portal de revendedores.
// Misma base que el panel de control (cliente de Supabase, estilos, formatos): se importa de ../proveedores/.
// Lo que ve cada revendedor sale SOLO de funciones de la base (rpc) que filtran por el usuario logueado:
// nunca se lee una tabla rev_* directo (guardan tokens de Mercado Libre y costos).
import { sb, $, $$, esc, qs, peso, peso0, fecha, fechaHora, hoy, parseMonto, LINK_RECUPERO, SUPABASE_ANON_KEY } from '../proveedores/app.js';

export { sb, $, $$, esc, qs, peso, peso0, fecha, fechaHora, hoy, parseMonto, LINK_RECUPERO, SUPABASE_ANON_KEY };
import { SUPABASE_URL } from '../proveedores/app.js';
import { veVentasRevendedores } from './permiso.js';
import { puede } from '../sistemas.js';
import { apiUrl } from './api-url.js';

// Función "Publicar en mi cuenta" (Edge Function rev-publicar). Para probar con la función corriendo en la compu:
// abrir la página en localhost y agregar ?api=http://localhost:8000 (publicada, ese parámetro se ignora).
const API_PUBLICAR = apiUrl(location, `${SUPABASE_URL}/functions/v1/rev-publicar`);
// Tienda Nube del revendedor (Edge Function rev-tn, 10/12/2026).
const API_TN = `${SUPABASE_URL}/functions/v1/rev-tn`;
// Sesión cerrada en el servidor (por ejemplo, alguien tocó "Salir" en otro dispositivo con la versión vieja, que
// cerraba todas): se borra la copia local y se manda a ingresar de nuevo, en vez de quedar trabado en "sesión venció".
async function sesionCerrada() {
  await cerrarLocal();
  location.replace('index.html?vencida=1');
  return new Promise(() => {}); // la página se va
}

// POST a rev-publicar con la sesión actual. Ante un 401 intenta renovar la sesión una vez; si tampoco sirve, a ingresar.
async function postPublicar(ruta, body, base = API_PUBLICAR) {
  for (let intento = 0; intento < 2; intento++) {
    const { data } = intento === 0 ? await sb.auth.getSession() : await sb.auth.refreshSession();
    if (!data?.session) return sesionCerrada();
    const r = await fetch(`${base}/${ruta}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${data.session.access_token}` },
      body: JSON.stringify(body),
    });
    if (r.status !== 401) return r;
  }
  return sesionCerrada();
}

export async function apiPublicar(ruta, body) {
  const r = await postPublicar(ruta, body);
  let j = null;
  try { j = await r.json(); } catch { /* sin cuerpo */ }
  if (!r.ok) throw new Error(j?.error || `No se pudo (HTTP ${r.status}).`);
  return j;
}

// Igual que apiPublicar, contra la función de Tienda Nube (rutas /panel/...).
export async function apiTN(ruta, body) {
  const r = await postPublicar(`panel/${ruta}`, body, API_TN);
  let j = null;
  try { j = await r.json(); } catch { /* sin cuerpo */ }
  if (!r.ok) throw new Error(j?.error || `No se pudo (HTTP ${r.status}).`);
  return j;
}
export const URL_CONECTAR_TN = `${API_TN}/conectar`;

// Igual que apiPublicar, para respuestas que son un archivo (la etiqueta de envío en PDF).
export async function apiPublicarArchivo(ruta, body) {
  const r = await postPublicar(ruta, body);
  if (!r.ok) {
    let j = null;
    try { j = await r.json(); } catch { /* sin cuerpo */ }
    throw new Error(j?.error || `No se pudo (HTTP ${r.status}).`);
  }
  return await r.blob();
}

export const num = new Intl.NumberFormat('es-AR');
export const quitarAcentos = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Lee todas las filas de una función que devuelve una tabla (se pagina de a 1000; las funciones ya traen su orden).
export async function leerRpc(fn, args = {}) {
  const out = [];
  for (let i = 0; ; i += 1000) {
    const { data, error } = await sb.rpc(fn, args).range(i, i + 999);
    if (error) throw error;
    out.push(...data);
    if (data.length < 1000) return out;
  }
}

// Usuarios sin email (ej. "casalavan"): en Supabase Auth se guardan como <usuario>@DOMINIO_USUARIOS, una dirección que
// no recibe correos (por eso a esos usuarios no se les ofrece recuperar la contraseña por mail).
export const DOMINIO_USUARIOS = 'usuarios.revendedores.pretahome.com.ar';
export const esUsuarioSinEmail = (v) => !String(v ?? '').includes('@');
export const emailDeUsuario = (v) => {
  const t = String(v ?? '').trim().toLowerCase();
  return esUsuarioSinEmail(t) ? `${t}@${DOMINIO_USUARIOS}` : t;
};

// "Salir" cierra la sesión SOLO en este navegador. Sin { scope: 'local' }, Supabase la cierra en todos los dispositivos
// de esa cuenta, y al revendedor le aparecía "Tu sesión venció" cada vez que alguien salía de su cuenta en otro lado (20/11/2026).
export async function salir() { await cerrarLocal(); location.href = 'index.html'; }

// Cierra la sesión en este navegador aunque el servidor ya la haya dado por cerrada (antes, con una sesión cerrada en
// otro lado, "Salir" fallaba y la pantalla de ingreso volvía a entrar sola con la sesión vieja: no se podía salir).
async function cerrarLocal() {
  try { await sb.auth.signOut({ scope: 'local' }); } catch { /* ya no existe en el servidor */ }
  try { Object.keys(localStorage).filter((k) => k.startsWith('sb-') && k.endsWith('-auth-token')).forEach((k) => localStorage.removeItem(k)); } catch { /* sin acceso al almacenamiento */ }
}

// Verifica la sesión y quién es: un revendedor (tiene cuenta en rev_usuarios) o alguien del equipo (admin/dueño, o con
// el sistema Revendedores tildado en Usuarios y accesos).
// `permitidos`: ['rev', 'admin']. Si no corresponde, redirige. Devuelve { tipo, nombre, cuenta? }.
/** «Márgenes» (10/12/2026): en prueba, solo el administrador y estos revendedores (4 = Florinda). Para abrirlo a todos,
 *  vaciar la condición acá y REV_MARGENES_PRUEBA en rev-publicar/precios.ts. */
export const MARGENES_PRUEBA = [4, 7, 14, 17]; // 4 Florinda, 7 Casapinar, 14 Pinarhome (14/12/2026), 17 Kabritienda (15/12/2026)
export const veMargenes = (s) => s.tipo === 'admin' || MARGENES_PRUEBA.includes(Number(s.cuenta?.id));
/** «Promociones» en prueba: solo estos revendedores (y el administrador). Para abrirla a todos, vaciar también
 *  REV_PROMOS_PRUEBA en rev-publicar/promos.ts. */
export const PROMOS_PRUEBA = [4, 7, 14, 17]; // 4 Florinda, 7 Casapinar, 14 Pinarhome (14/12/2026), 17 Kabritienda (15/12/2026)
export const vePromos = (s) => s.tipo === 'admin' || PROMOS_PRUEBA.includes(Number(s.cuenta?.id));

export async function guardRev(permitidos = ['rev', 'admin']) {
  if (SUPABASE_ANON_KEY.startsWith('PEGAR')) throw new Error('anon key sin configurar');
  const { data } = await sb.auth.getSession();
  if (!data.session) { location.replace('index.html'); throw new Error('sin sesión'); }
  // La sesión guardada puede estar cerrada en el servidor: se confirma con Supabase al abrir cada página.
  const { error: eu } = await sb.auth.getUser();
  if (eu && (eu.status === 401 || eu.status === 403 || /session/i.test(eu.message))) { await sesionCerrada(); throw new Error('sesión cerrada'); }
  const { data: cu } = await sb.rpc('rev_mi_cuenta');
  let s = null;
  if (cu?.length) {
    s = { tipo: 'rev', nombre: cu[0].nickname || data.session.user.email, cuenta: cu[0] };
    // "Mi Tienda Nube" solo para los revendedores habilitados (10/12/2026: por ahora solo Florinda).
    const { data: tn } = await sb.rpc('rev_tn_habilitado');
    s.tiendanube = tn === true;
  }
  else {
    const { data: p } = await sb.from('cc_perfiles').select('nombre,rol,sistemas').eq('id', data.session.user.id).maybeSingle();
    if (puede(p, 'revendedores')) s = { tipo: 'admin', nombre: p.nombre, gestion: puede(p, 'gestion') };
    // «Revendedores: solo ventas» (16/12/2026): solo «Todas las ventas» y «Entregas del día»; cualquier otra pantalla lo lleva a Ventas.
    else if (p?.sistemas?.includes('revendedores_ventas')) {
      if (!/\/(ventas|entregas)\.html$/.test(location.pathname)) { location.replace('ventas.html'); throw new Error('solo ventas'); }
      s = { tipo: 'admin', nombre: p.nombre, soloVentas: true };
    }
    // Equipo con permiso de solo ver ventas: va a esa pantalla (sin cerrarle la sesión).
    else if (p && await veVentasRevendedores(sb)) { location.replace('consolidado.html'); throw new Error('solo ventas'); }
  }
  if (!s) { await sb.auth.signOut({ scope: 'local' }); location.replace('index.html?sinacceso=1'); throw new Error('sin acceso'); }
  if (!permitidos.includes(s.tipo)) { location.replace(s.tipo === 'admin' ? 'dashboard.html' : 'catalogo.html'); throw new Error('rol incorrecto'); }
  return s;
}

// Menú del administrador en grupos desplegables (8/12/2026, pedido del usuario). Quedan cerrados salvo el de la pantalla
// actual y los que la persona dejó abiertos (se recuerda en el navegador). En el celular se ven todos en la fila.
const GRUPOS_ADMIN = [
  ['publicaciones', 'Publicaciones', [['vinculadas.html', 'Vinculadas', 'vinculadas'], ['minimos-admin.html', 'Precios mínimos', 'minimos-admin'], ['especiales.html', 'Precios especiales', 'especiales'], ['precios.html', 'Precios bajos', 'precios'], ['precios.html?vista=margen', 'Márgenes', 'margenes'], ['promociones.html', 'Promociones', 'promos'], ['catalogo.html', 'Catálogo revendedor', 'catalogo']]],
  ['ventas', 'Ventas', [['ventas.html', 'Todas las ventas', 'ventas'], ['entregas.html', 'Entregas del día', 'entregas']]],
  ['config', 'Configuración', [['admin.html', 'Administración', 'admin'], ['estado.html', 'Estado del sistema', 'estado']]],
];
// Menú del revendedor (10/12/2026, pedido del usuario). Ventas y Mi cuenta van sueltos, debajo de los grupos.
const GRUPOS_REV = [
  ['precios', 'Precios', [['precios.html?vista=margen', 'Márgenes', 'margenes'], ['precios.html', 'Precios bajos', 'precios'], ['minimos.html', 'Precios mínimos', 'minimos'], ['promociones.html', 'Promociones', 'promos']]],
  ['publicaciones', 'Publicaciones', [['catalogo.html', 'Catálogo PAH', 'catalogo'], ['publicaciones.html', 'Mis publicaciones', 'publicaciones'], ['tiendanube.html', 'Mi Tienda Nube', 'tiendanube'], ['configuracion.html', 'Configuración', 'configuracion']]],
];
const BETA = ['margenes', 'promos', 'tiendanube'];
const ESTILO_BETA = '.rev-beta{display:inline-block;margin-left:6px;padding:1px 5px;border-radius:4px;background:#F5B700;color:#3A2A00;font-size:9px;font-weight:800;letter-spacing:.06em;line-height:1.4;vertical-align:middle}';
const ABIERTOS = 'rev_menu_abierto', CERRADOS = 'rev_menu_cerrado';
const leerLista = (clave) => { try { const v = JSON.parse(localStorage.getItem(clave)); return Array.isArray(v) ? v : []; } catch { return []; } };
const leerAbiertos = () => leerLista(ABIERTOS), leerCerrados = () => leerLista(CERRADOS);

// Menú lateral (en el celular se vuelve una fila que se desliza, igual que el panel de control).
export function navRev(sesion, activa) {
  // Secciones nuevas en prueba: llevan la etiqueta BETA en el menú (14/12/2026, pedido del usuario).
  const beta = (k) => (BETA.includes(k) ? ' <span class="rev-beta">BETA</span>' : '');
  const it = (href, txt, k, cls = '') => `<a href="${href}" class="${[cls, activa === k ? 'on' : ''].filter(Boolean).join(' ')}"${activa === k ? ' aria-current="page"' : ''}>${txt}${beta(k)}</a>`;
  const el = document.createElement('nav');
  el.className = 'side';
  el.setAttribute('aria-label', 'Portal de revendedores');
  const admin = sesion.tipo === 'admin';
  // Revendedor: GRUPOS_REV, Ventas y Mi cuenta. Administrador: Dashboard y GRUPOS_ADMIN.
  const abiertos = leerAbiertos(), cerrados = leerCerrados();
  const grupo = ([id, titulo, items]) => {
    // «Precios especiales» muestra costos: solo con el sistema Gestión.
    const ver = items.filter(([, , k]) => (k !== 'especiales' || sesion.gestion) && (k !== 'tiendanube' || sesion.tiendanube) && (k !== 'margenes' || veMargenes(sesion)) && (k !== 'promos' || vePromos(sesion)));
    // Al revendedor los grupos le arrancan abiertos (son pocos); al administrador, cerrados.
    const abierto = (admin ? abiertos.includes(id) : !cerrados.includes(id)) || ver.some(([, , k]) => k === activa);
    return `<button type="button" class="grupo" data-grupo="${id}" aria-expanded="${abierto}" aria-controls="menu-${id}">${titulo}</button>` +
      `<div class="items" id="menu-${id}">${ver.map(([h, t, k]) => it(h, t, k, 'sub')).join('')}</div>`;
  };
  el.innerHTML = `<div class="marca"><img src="../assets/logo-white.png" alt="Pret a Home" onerror="this.remove()"><div class="titulo">${admin ? 'Admin. revendedores' : 'Revendedores'}</div></div>` +
    '<div class="links">' + (sesion.soloVentas
      ? it('../inicio.html', '← Inicio', 'portada') + it('ventas.html', 'Todas las ventas', 'ventas') + it('entregas.html', 'Entregas del día', 'entregas')
      : admin
      ? it('../inicio.html', '← Inicio', 'portada') + it('dashboard.html', 'Dashboard', 'dashboard') + it('cobros.html', 'Cobros', 'cobros') + GRUPOS_ADMIN.map(grupo).join('')
      : GRUPOS_REV.map(grupo).join('') + it('ventas.html', 'Ventas', 'ventas') + it('cuenta.html', 'Mi cuenta', 'cuenta')) +
    '<span class="sp"></span></div>' +
    `<div class="usuario"><span>${esc(sesion.nombre)}</span><a href="#" id="salir">Salir</a></div>`;
  if (!document.getElementById('rev-beta-css')) {
    const st = document.createElement('style'); st.id = 'rev-beta-css'; st.textContent = ESTILO_BETA; document.head.append(st);
  }
  document.body.classList.add('panel');
  document.body.prepend(el);
  const links = $('.links', el), on = $('a.on', el);
  if (links && on) links.scrollLeft = Math.max(0, on.offsetLeft - 24);
  $$('button[data-grupo]', el).forEach((b) => (b.onclick = () => {
    const abrir = b.getAttribute('aria-expanded') !== 'true';
    b.setAttribute('aria-expanded', abrir);
    // Administrador: se recuerdan los abiertos. Revendedor: los que cerró.
    const [clave, leer, anotar] = admin ? [ABIERTOS, leerAbiertos, abrir] : [CERRADOS, leerCerrados, !abrir];
    const otros = leer().filter((g) => g !== b.dataset.grupo);
    try { localStorage.setItem(clave, JSON.stringify(anotar ? [...otros, b.dataset.grupo] : otros)); } catch { /* vale solo en esta pantalla */ }
  }));
  $('#salir').onclick = (e) => { e.preventDefault(); salir(); };
  if (sesion.cuenta?.modo === 'sombra') {
    const b = document.createElement('div');
    b.className = 'wrap'; b.style.cssText = 'flex:0 0 100%;padding:0;max-width:none;order:-1';
    b.innerHTML = '<div style="background:#FFF1C2;color:#6B4E00;padding:8px 16px;font-size:13px;font-weight:600;text-align:center">Modo prueba: todavía no se descuenta stock ni se cobran ventas reales.</div>';
    document.body.prepend(b);
  }
}

// ---- Estados de las órdenes ----
export const ESTADO_ORDEN = {
  nueva: ['En proceso', 'warn'], sombra: ['Simulada (prueba)', 'ejemplo'], descontada: ['Confirmada', 'ok'],
  sin_stock: ['Sin stock', 'bad'], error: ['Con error', 'bad'], cancelada: ['Cancelada', ''],
};
export const chipOrden = (e) => { const [t, c] = ESTADO_ORDEN[e] || [e, '']; return `<span class="chip ${c}">${esc(t)}</span>`; };

// Fecha (AAAA-MM-DD) en hora de Argentina de un timestamp, y el lunes de esa semana.
export const diaAR = (ts) => new Date(ts).toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
export function lunesDe(dia) {
  const d = new Date(dia + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
export const sumarDias = (dia, n) => { const d = new Date(dia + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// Selección de productos para la planilla (se recuerda en este navegador).
const CLAVE_SEL = 'rev_seleccion';
export function leerSeleccion() { try { return new Set(JSON.parse(localStorage.getItem(CLAVE_SEL) || '[]')); } catch { return new Set(); } }
export function guardarSeleccion(set) { try { localStorage.setItem(CLAVE_SEL, JSON.stringify([...set])); } catch { /* sin almacenamiento: la selección dura solo esta página */ } }
