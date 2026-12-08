// reposicion/dashboard/proveedores/app.js — helpers compartidos por todas las pantallas de Proveedores.
import '../menu-movil.js'; // menú hamburguesa en el celular
import { puede, sistemaDePagina } from '../sistemas.js';
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY, LECTURA_IA } from './config.js';

export { SUPABASE_URL, SUPABASE_ANON_KEY, LECTURA_IA };
// El link del mail "olvidé mi contraseña" llega con #...type=recovery (o #error=... si venció).
// Se lee antes de crear el cliente porque el cliente limpia el # al tomar la sesión.
export const LINK_RECUPERO = new URLSearchParams(location.hash.slice(1));
export const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const qs = (k) => new URLSearchParams(location.search).get(k);

const m2 = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const m0 = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });
export const peso = (n) => (n == null ? '—' : m2.format(Number(n)));
export const peso0 = (n) => (n == null ? '—' : m0.format(Number(n)));
const u2 = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 2 });
export const dolar = (n) => (n == null ? '—' : u2.format(Number(n)));
export const fecha = (d) => (d ? new Date(d.length > 10 ? d : d + 'T12:00:00').toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—');
export const fechaHora = (d) => (d ? new Date(d).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
export const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
export const parseMonto = (s) => parseFloat(String(s).replace(/\./g, '').replace(',', '.'));

export const ESTADO = {
  pendiente_control: ['En revisión', 'warn'], controlada: ['Controlada', 'ok'], con_diferencia: ['Con diferencia', 'bad'], anulada: ['Anulada', ''], borrador: ['Borrador', ''],
};
export const chipEstado = (e) => `<span class="chip ${ESTADO[e]?.[1] || ''}">${esc(ESTADO[e]?.[0] || e)}</span>`;

// Las rutas se resuelven contra esta carpeta (proveedores/) para que anden igual desde operaciones/.
const aca = (p) => new URL(p, import.meta.url).href;
// Todos entran por Inicio y desde ahí van a sus sistemas.
export const rutaPara = () => aca('../inicio.html');
// Pantalla a la que volver después de ingresar (?volver=). Solo páginas de este tablero: nunca otro sitio.
export function rutaVolver(volver) {
  if (!/^([a-z_]+\/)?[a-z_]+\.html(\?[A-Za-z0-9_=&%.-]*)?$/.test(volver || '') || /^proveedores\/index\.html/.test(volver)) return null;
  return aca('../' + volver);
}

// Verifica sesión y que la persona tenga el sistema de esta página (ver ../sistemas.js). Si no, va a Inicio.
// Devuelve el perfil.
export async function guard() {
  if (SUPABASE_ANON_KEY.startsWith('PEGAR')) {
    document.body.innerHTML = '<div class="narrow"><h1>Falta configurar</h1><p>Pegá la anon key de Supabase en <code>config.js</code>.</p></div>';
    throw new Error('anon key sin configurar');
  }
  const { data } = await sb.auth.getSession();
  if (!data.session) { location.replace(aca('index.html')); throw new Error('sin sesión'); }
  const { data: p } = await sb.from('cc_perfiles').select('id,nombre,rol,sistemas').eq('id', data.session.user.id).maybeSingle();
  if (!p) { await sb.auth.signOut(); location.replace(aca('index.html')); throw new Error('sin perfil'); }
  if (!puede(p, sistemaDePagina(location.pathname))) { location.replace(rutaPara()); throw new Error('sin ese sistema'); }
  return p;
}

export async function salir() { await sb.auth.signOut(); location.href = aca('index.html'); }

// Rubros sugeridos para cargar costos (se puede escribir uno nuevo).
export const RUBROS_COSTO = {
  fijo: ['Alquiler', 'Sueldos y cargas sociales', 'Servicios (luz, gas, internet)', 'Contador y administración', 'Software y suscripciones', 'Seguros', 'Impuestos fijos', 'Otros'],
  variable: ['Horas extra', 'Comisiones de marketplace', 'Envíos y logística', 'Packaging', 'Publicidad', 'Impuestos sobre ventas', 'Costos de cobro / financieros', 'Mercadería dañada o devuelta', 'Otros'],
};

// Lectura paginada con orden fijo (sin orden, las páginas pueden repetir o perder filas).
// `armar(q)` agrega los filtros; `orden` es la lista de columnas para ordenar.
export async function leerTodo(tabla, cols, orden, armar = (q) => q) {
  const out = [];
  for (let i = 0; ; i += 1000) {
    let q = armar(sb.from(tabla).select(cols));
    for (const o of orden) q = q.order(o);
    const { data, error } = await q.range(i, i + 999);
    if (error) throw error;
    out.push(...data);
    if (data.length < 1000) return out;
  }
}
export const sumarMes = (ym, n) => { let [y, m] = ym.split('-').map(Number); m += n; y += Math.floor((m - 1) / 12); m = ((m - 1) % 12 + 12) % 12 + 1; return `${y}-${String(m).padStart(2, '0')}`; };

// ---- Costos que se repiten ----
// Campo "Se repite" del formulario de costos. Fijos arrancan en "todos los meses", variables en "solo este mes".
export function camposRepite(tipo, mes) {
  const def = tipo === 'fijo' ? 'siempre' : 'no';
  return `<div><label for="rep">Se repite</label><select id="rep">
    <option value="no" ${def === 'no' ? 'selected' : ''}>Solo este mes</option>
    <option value="siempre" ${def === 'siempre' ? 'selected' : ''}>Todos los meses (sin fin)</option>
    <option value="hasta">Todos los meses hasta…</option></select></div>
  <div id="repHastaBox" hidden><label for="repHasta">Último mes</label><input type="month" id="repHasta" value="${mes}"></div>`;
}
export function activarRepite() {
  const sync = () => ($('#repHastaBox').hidden = $('#rep').value !== 'hasta');
  $('#rep').onchange = sync; sync();
}
// ---- Costos en dólares ----
// Selector de moneda del importe (por defecto, pesos).
export const camposMoneda = (moneda = 'ARS', id = 'moneda') => `<select id="${id}" aria-label="Moneda" style="width:auto">
  <option value="ARS" ${moneda === 'ARS' ? 'selected' : ''}>Pesos</option><option value="USD" ${moneda === 'USD' ? 'selected' : ''}>USD</option></select>`;
// Columnas de moneda para guardar un costo. En USD la base lo pasa a pesos con el dólar oficial (venta) del día 1
// del mes (trigger cc_costos_convertir); cotizacion: null fuerza ese cálculo.
export const montoEn = (moneda, monto) => (moneda === 'USD'
  ? { moneda, monto: 0, monto_usd: monto, cotizacion: null }
  : { moneda: 'ARS', monto, monto_usd: null, cotizacion: null });
// Trae el dólar oficial BNA (argentinadatos.com, un valor por día) y guarda en cc_cotizaciones_usd lo que falte
// (y los últimos 10 días, por si se corrigieron). Si falla, la pantalla sigue con lo que ya hay guardado.
export async function actualizarDolar() {
  try {
    const { data: ult } = await sb.from('cc_cotizaciones_usd').select('fecha').order('fecha', { ascending: false }).limit(1);
    const r = await fetch('https://api.argentinadatos.com/v1/cotizaciones/dolares/oficial');
    if (!r.ok) return;
    const d = ult?.[0]?.fecha ? new Date(ult[0].fecha + 'T12:00:00') : null;
    if (d) d.setDate(d.getDate() - 10);
    const desde = d ? d.toLocaleDateString('en-CA') : '';
    const xs = (await r.json()).filter((x) => x.fecha >= desde && Number(x.venta) > 0)
      .map((x) => ({ fecha: x.fecha, compra: x.compra, venta: x.venta, actualizado_at: new Date().toISOString() }));
    for (let i = 0; i < xs.length; i += 1000) await sb.from('cc_cotizaciones_usd').upsert(xs.slice(i, i + 1000), { onConflict: 'fecha' });
  } catch (e) { console.warn('No se pudo actualizar el dólar', e); }
}
// Debajo del importe en pesos: "US$ 50 × $1.540 (dólar del 01/10)", o provisorio si todavía no está el del día 1.
export function detalleDolar(c, provisorio = c.cotizacion_fecha < c.periodo) {
  if (c.moneda !== 'USD') return '';
  const f = c.cotizacion_fecha ? c.cotizacion_fecha.slice(8, 10) + '/' + c.cotizacion_fecha.slice(5, 7) : '';
  return `<div class="small muted">${dolar(c.monto_usd)} × ${peso(c.cotizacion)}${provisorio
    ? ` <span class="chip warn" title="Todavía no está el dólar del día 1 de este mes: se usó el del ${f} y se corrige solo cuando aparezca">provisorio</span>` : ` (dólar del ${f})`}</div>`;
}

// ---- Atribución de costos: de qué marcas, canales y áreas es cada costo ----
// Si es de varias marcas/canales se reparte por las ventas del mes; si es de varias áreas, en partes iguales
// (vista v_costos_atribucion).
export const ATRIB = {
  marcas: { titulo: 'Marca', ops: { pret: 'Pret a Home', lavan: 'Casa Laván' } },
  canales: { titulo: 'Canal', ops: { tn: 'Tienda Nube', ml: 'Mercado Libre', local: 'Local' } },
  areas: { titulo: 'Área', ops: { ventas: 'Ventas', marketing: 'Marketing', operaciones: 'Operaciones', atencion: 'Atención al cliente' } },
};
// Casillas de las tres atribuciones (todas tildadas = mix). `p` = prefijo de los ids, para tener dos formularios en la página.
export function camposAtribucion(c = {}, p = 'at') {
  return Object.entries(ATRIB).map(([k, a]) => `<fieldset style="border:0;padding:0;margin:0 0 12px"><legend class="small" style="font-weight:600;margin-bottom:6px">${a.titulo}</legend>
    <div class="row wrapRow" style="gap:6px 16px">${Object.entries(a.ops).map(([v, t]) => `<label style="display:inline-flex;gap:6px;align-items:center;font-weight:400;margin:0"><input type="checkbox" name="${p}-${k}" value="${v}" ${!c[k] || c[k].includes(v) ? 'checked' : ''}>${t}</label>`).join('')}</div></fieldset>`).join('');
}
// Lee las casillas; devuelve { marcas, canales, areas } o { error }.
export function leerAtribucion(p = 'at') {
  const out = {};
  for (const [k, a] of Object.entries(ATRIB)) {
    out[k] = $$(`input[name="${p}-${k}"]:checked`).map((i) => i.value);
    if (!out[k].length) return { error: `Elegí al menos una opción en ${a.titulo}.` };
  }
  return out;
}
// "Pret a Home · TN + ML · Marketing"; lo que está en todas se omite. '' si es mix en las tres.
export function textoAtribucion(c) {
  const corto = { tn: 'TN', ml: 'ML' };
  return Object.entries(ATRIB).filter(([k, a]) => c[k] && c[k].length < Object.keys(a.ops).length)
    .map(([k, a]) => c[k].map((v) => corto[v] || a.ops[v]).join(' + ')).join(' · ');
}

// Guarda un costo: si se repite, crea el costo recurrente y carga sus meses hasta el mes en curso.
export async function guardarCosto({ tipo, categoria, concepto, monto, mes, nota, moneda = 'ARS', atrib = {} }) {
  const rep = $('#rep').value, hasta = $('#repHasta').value, m = { ...montoEn(moneda, monto), ...atrib };
  if (rep === 'no') return sb.from('cc_costos').insert({ tipo, categoria, concepto, ...m, periodo: mes + '-01', nota });
  if (rep === 'hasta' && (!hasta || hasta < mes)) return { error: { message: 'El último mes tiene que ser igual o posterior al mes de inicio.' } };
  const { error } = await sb.from('cc_costos_recurrentes').insert({ tipo, categoria, concepto, ...m, desde: mes + '-01', hasta: rep === 'hasta' ? hasta + '-01' : null, nota });
  if (error) return { error };
  return sb.rpc('cc_costos_al_dia');
}

// Menú lateral del panel de control (pantallas de administración).
export function nav(perfil, activa) {
  const it = (href, txt, k, cls = '') => `<a href="${href}" class="${[cls, activa === k ? 'on' : ''].filter(Boolean).join(' ')}"${activa === k ? ' aria-current="page"' : ''}>${txt}</a>`;
  const plegados = menuPlegado();
  // El grupo de la pantalla actual arranca siempre abierto, aunque se haya cerrado antes.
  const grupo = (id, titulo, items) => {
    const abierto = !plegados.includes(id) || items.some(([, , k]) => k === activa);
    return `<button type="button" class="grupo" data-grupo="${id}" aria-expanded="${abierto}" aria-controls="menu-${id}">${titulo}</button>` +
      `<div class="items" id="menu-${id}">${items.map(([href, txt, k]) => it(href, txt, k, 'sub')).join('')}</div>`;
  };
  const el = document.createElement('nav');
  el.className = 'side';
  el.setAttribute('aria-label', 'Panel de control');
  // Los links van dentro de .links: en la compu es transparente al layout (display: contents); en el celular es una fila que se desliza.
  el.innerHTML = '<div class="marca"><img src="../assets/logo-white.png" alt="Pret a Home" onerror="this.remove()"><div class="titulo">Panel de control</div></div>' +
    '<div class="links">' + it('../inicio.html', '← Inicio', 'portada') + it('admin.html', 'Resumen', 'inicio') +
    grupo('ventas', 'Ventas', [['ventas.html', 'Scorecard', 'scorecard'], ['ventas-dashboard.html', 'Dashboard', 'dashboard']]) +
    grupo('proveedores', 'Proveedores', [['proveedores.html', 'Cuenta corriente', 'prov'], ['ordenes.html', 'Órdenes de compra', 'ordenes'], ['agenda.html', 'Agenda de pagos', 'agenda']]) +
    grupo('gestion', 'Gestión', [['costos.html', 'Costos', 'costos'], ['equipo.html', 'Equipo', 'equipo'], ['cashflow.html', 'Cashflow', 'cashflow'], ['pyl.html', 'P&amp;L', 'pyl']]) +
    (puede(perfil, 'operaciones') || puede(perfil, 'marketing') ? '<div class="grupo">Otras plataformas</div>' : '') + (puede(perfil, 'operaciones') ? it('../operaciones/empaquetado.html', 'Operaciones Pret a Home ↗', 'operaciones') : '') + (puede(perfil, 'marketing') ? it('../marketing/dashboard.html', 'Marketing ↗', 'marketing') : '') +
    `<span class="sp"></span><a href="nuevo.html" class="reg ${activa === 'nuevo' ? 'on' : ''}">＋ Registrar</a></div>` +
    `<div class="usuario"><span>${esc(perfil.nombre)}</span><a href="#" id="salir">Salir</a></div>`;
  document.body.classList.add('panel');
  document.body.prepend(el);
  centrarActiva(el);
  $$('button[data-grupo]', el).forEach((b) => (b.onclick = () => {
    const abrir = b.getAttribute('aria-expanded') !== 'true';
    b.setAttribute('aria-expanded', abrir);
    const otros = menuPlegado().filter((g) => g !== b.dataset.grupo);
    try { localStorage.setItem(MENU_PLEGADO, JSON.stringify(abrir ? otros : [...otros, b.dataset.grupo])); } catch { /* sin almacenamiento: vale solo en esta pantalla */ }
  }));
  $('#salir').onclick = (e) => { e.preventDefault(); salir(); };
}

// Grupos del menú que la persona dejó cerrados (se recuerda en este navegador).
const MENU_PLEGADO = 'panel_menu_plegado';
function menuPlegado() {
  try { const v = JSON.parse(localStorage.getItem(MENU_PLEGADO)); return Array.isArray(v) ? v : []; } catch { return []; }
}

// En el celular los links del menú se deslizan: deja a la vista el de la pantalla actual.
function centrarActiva(el) {
  const links = $('.links', el), on = $('a.on', el);
  if (links && on) links.scrollLeft = Math.max(0, on.offsetLeft - 24);
}

// Menú de Reposición para sus pantallas que viven en esta carpeta (usan la sesión y el estilo del panel).
// Es el mismo menú que NAV_MENU en ../app.js: si cambia uno, cambiar el otro.
const MENU_REPO = 'repo_menu_abierto';
function repoAbierto() {
  try { const v = JSON.parse(localStorage.getItem(MENU_REPO)); return Array.isArray(v) ? v : []; } catch { return []; }
}
export function navReposicion(perfil, activa) {
  const it = (href, txt, k, cls = '') => `<a href="${href}" class="${[cls, activa === k ? 'on' : ''].filter(Boolean).join(' ')}"${activa === k ? ' aria-current="page"' : ''}>${txt}</a>`;
  let carrito = 0;
  try { carrito = JSON.parse(localStorage.getItem('repo_carrito') || '[]').length; } catch { /* sin carrito */ }
  const abiertos = repoAbierto();
  const grupo = (id, titulo, items) => {
    const abierto = abiertos.includes(id) || items.some(([, , k]) => k === activa);
    const cuenta = carrito && items.some(([, , k]) => k === 'pedido') ? `<span class="cuenta" title="Productos en el carrito">${carrito}</span>` : '';
    return `<button type="button" class="grupo" data-grupo="${id}" aria-expanded="${abierto}" aria-controls="menu-${id}">${titulo}${cuenta}</button>` +
      `<div class="items" id="menu-${id}">${items.map(([href, txt, k]) => it(href, txt, k, 'sub')).join('')}</div>`;
  };
  const el = document.createElement('nav');
  el.className = 'side';
  el.setAttribute('aria-label', 'Reposición');
  el.innerHTML = '<div class="marca"><img src="../assets/logo-white.png" alt="Pret a Home" onerror="this.remove()"><div class="titulo">Reposición</div></div>' +
    '<div class="links">' + it('../inicio.html', '← Inicio', 'portada') + it('../hoy.html', 'Qué hacer hoy', 'hoy') +
    grupo('tablero', 'Tablero', [['../index.html', 'Todos los productos', 'tablero'], ['../index.html?vista=estrella', 'Productos estrella', 'estrella']]) +
    grupo('pedidos', 'Pedidos', [['../pedido.html', carrito ? `Carrito (${carrito})` : 'Carrito', 'pedido'], ['../historial_pedidos.html', 'Pedidos hechos', 'pedidos'], ['pendientes.html', 'Faltante por proveedor', 'pendientes'], ['fechas.html', 'Fechas de entrega', 'fechas']]) +
    grupo('stock', 'Stock', [['ingresos.html', 'Ingresos recibidos', 'ingresos'], ['stock.html', 'Análisis de stock', 'stock'], ['../analisis_stock.html', 'Stock por categoría', 'analisis'], ['../historial_quiebres.html', 'Quiebres', 'quiebres']]) +
    it('../armado.html', 'Armado de pedidos', 'armado') +
    (puede(perfil, 'gestion') ? '<div class="grupo">Otras plataformas</div>' + it('admin.html', 'Gestión ↗', 'panel') : '') + '<span class="sp"></span></div>' +
    `<div class="usuario"><span>${esc(perfil.nombre)}</span><a href="#" id="salir">Salir</a></div>`;
  document.body.classList.add('panel');
  document.body.prepend(el);
  centrarActiva(el);
  $$('button[data-grupo]', el).forEach((b) => (b.onclick = () => {
    const abrir = b.getAttribute('aria-expanded') !== 'true';
    b.setAttribute('aria-expanded', abrir);
    const otros = repoAbierto().filter((g) => g !== b.dataset.grupo);
    try { localStorage.setItem(MENU_REPO, JSON.stringify(abrir ? [...otros, b.dataset.grupo] : otros)); } catch { /* vale solo en esta pantalla */ }
  }));
  $('#salir').onclick = (e) => { e.preventDefault(); salir(); };
}

// Menú de la plataforma Operaciones Pret a Home. Misma sesión y mismo estilo que el panel de control.
// Mercado Libre y Operaciones son dos permisos distintos: cada uno muestra lo suyo.
export function navOperaciones(perfil, activa) {
  const it = (href, txt, k) => `<a href="${href}" class="${activa === k ? 'on' : ''}"${activa === k ? ' aria-current="page"' : ''}>${txt}</a>`;
  const el = document.createElement('nav');
  el.className = 'side';
  el.setAttribute('aria-label', 'Operaciones Pret a Home');
  el.innerHTML = '<div class="marca"><img src="../assets/logo-white.png" alt="Pret a Home" onerror="this.remove()"><div class="titulo">Operaciones</div></div>' +
    '<div class="links">' + it('../inicio.html', '← Inicio', 'portada') + (puede(perfil, 'mercadolibre') ? it('mercadolibre.html', 'Mercado Libre', 'mercadolibre') : '') +
      (puede(perfil, 'operaciones') ? it('empaquetado.html', 'Empaquetado', 'empaquetado') + it('perdido.html', 'Stock perdido', 'perdido') + it('devoluciones.html', 'Devoluciones', 'devoluciones') : '') +
      (puede(perfil, 'gestion') ? '<div class="grupo">Otras plataformas</div>' + it('../proveedores/admin.html', 'Panel de control ↗', 'panel') : '') + '<span class="sp"></span></div>' +
    `<div class="usuario"><span>${esc(perfil.nombre)}</span><a href="#" id="salir">Salir</a></div>`;
  document.body.classList.add('panel');
  document.body.prepend(el);
  centrarActiva(el);
  $('#salir').onclick = (e) => { e.preventDefault(); salir(); };
}

// Menú de la plataforma de Marketing (Tienda Nube). Mismo estilo y sesión que el resto, pero SIN links a otras plataformas:
// para cambiar de sistema se pasa por Inicio.
export function navMarketing(perfil, activa) {
  const it = (href, txt, k) => `<a href="${href}" class="${activa === k ? 'on' : ''}"${activa === k ? ' aria-current="page"' : ''}>${txt}</a>`;
  const el = document.createElement('nav');
  el.className = 'side';
  el.setAttribute('aria-label', 'Marketing');
  el.innerHTML = '<div class="marca"><img src="../assets/logo-white.png" alt="Pret a Home" onerror="this.remove()"><div class="titulo">Marketing</div></div>' +
    '<div class="links">' + it('../inicio.html', '← Inicio', 'portada') + it('dashboard.html', 'Dashboard', 'dashboard') + it('scorecard.html', 'Scorecard', 'scorecard') + it('publicaciones.html', 'Publicaciones', 'publicaciones') + it('reposicion.html', 'Reposición', 'reposicion') + it('estrategias.html', 'Estrategias', 'estrategias') + it('tareas.html', 'Tareas', 'tareas') + it('publicidad.html', 'Publicidad', 'publicidad') + it('trafico.html', 'Tráfico', 'trafico') + '<span class="sp"></span></div>' +
    `<div class="usuario"><span>${esc(perfil.nombre)}</span><a href="#" id="salir">Salir</a></div>`;
  document.body.classList.add('panel');
  document.body.prepend(el);
  centrarActiva(el);
  $('#salir').onclick = (e) => { e.preventDefault(); salir(); };
}

// ---- Buscador de SKU (hoja a pantalla completa) ----
export const etiquetaProducto = (p) => [p.producto, p.color, p.medida].filter(Boolean).join(' · ');

export function pickSku({ inicial = '', onPick }) {
  const sheet = document.createElement('div');
  sheet.className = 'sheet';
  sheet.innerHTML = `<div class="row" style="margin-bottom:12px"><input id="q" placeholder="Buscar SKU o producto…" autocomplete="off"><button class="btn" id="cerrar">Cerrar</button></div><div id="res"></div>`;
  document.body.appendChild(sheet);
  const q = $('#q', sheet), res = $('#res', sheet);
  q.value = inicial; q.focus();
  $('#cerrar', sheet).onclick = () => sheet.remove();
  let t, lista = [];
  const buscar = async () => {
    const tokens = q.value.toLowerCase().split(/\s+/).filter(Boolean);
    if (!tokens.length) { res.innerHTML = ''; return; }
    res.innerHTML = '<p class="muted"><span class="spin"></span> Buscando…</p>';
    let query = sb.from('cc_productos').select('sku,producto,color,medida').limit(30);
    for (const tk of tokens) query = query.ilike('busqueda', `%${tk.replace(/[%_,()]/g, '')}%`);
    const { data } = await query;
    lista = data || [];
    res.innerHTML = lista.length
      ? lista.map((p, i) => `<button class="pick" data-i="${i}"><b>${esc(p.sku)}</b><br><span class="muted small">${esc(etiquetaProducto(p))}</span></button>`).join('')
      : '<p class="muted">No encontré nada. Probá con menos palabras.</p>';
  };
  q.oninput = () => { clearTimeout(t); t = setTimeout(buscar, 250); };
  res.onclick = (e) => { const b = e.target.closest('[data-i]'); if (b) { const p = lista[+b.dataset.i]; sheet.remove(); onPick(p); } };
  if (inicial) buscar();
}

// ---- Fotos: achicar a ~1600px JPEG ----
export async function achicar(file, max = 1600, calidad = 0.82) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('No pude procesar la foto'))), 'image/jpeg', calidad));
}
export const aBase64 = (blob) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = () => no(r.error); r.readAsDataURL(blob); });
