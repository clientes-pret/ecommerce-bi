// menu.js — menú propio del panel de Logística: se contrae y se expande entero, y cada grupo también.
const GRUPOS = [
  ['reparto', 'Reparto', [['paquetes.html', 'Paquetes', 'lg-paquetes'], ['asignar.html', 'Asignar', 'lg-asignar'], ['etiquetas.html', 'Etiquetas Tiendanube', 'lg-etiquetas']]],
  ['equipo', 'Equipo', [['choferes.html', 'Choferes', 'lg-choferes']]],
  ['config', 'Configuración', [['zonas.html', 'Zonas', 'lg-zonas'], ['zonas.html?ver=cp', 'Códigos postales', 'lg-cp'], ['zonas.html?ver=tipos', 'Envíos que entran', 'lg-tipos'], ['zonas.html?ver=pagos', 'Pagos y operación', 'lg-pagos']]],
];
// Lo que la persona dejó cerrado se recuerda en este navegador.
const PLEGADOS = 'logistica_menu_plegado', CERRADO = 'logistica_menu_cerrado';
const leer = (k, si) => { try { return JSON.parse(localStorage.getItem(k)) ?? si; } catch { return si; } };
const guardar = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* vale solo en esta pantalla */ } };

export function navLogistica(perfil, activa, { $, $$, esc, salir }) {
  const it = ([href, txt, k], cls = '') => `<a href="${href}" class="${[cls, activa === k ? 'on' : ''].filter(Boolean).join(' ')}"${activa === k ? ' aria-current="page"' : ''}>${txt}</a>`;
  const plegados = leer(PLEGADOS, []);
  const grupo = ([id, titulo, items]) => {
    // El grupo de la pantalla actual arranca abierto, aunque se haya cerrado antes.
    const abierto = !plegados.includes(id) || items.some(([, , k]) => k === activa);
    return `<button type="button" class="grupo" data-grupo="${id}" aria-expanded="${abierto}" aria-controls="menu-${id}">${titulo}</button>` +
      `<div class="items" id="menu-${id}">${items.map((i) => it(i, 'sub')).join('')}</div>`;
  };
  const celular = matchMedia('(max-width: 760px)');
  const el = document.createElement('nav');
  el.className = 'side lg-menu';
  el.setAttribute('aria-label', 'Logística');
  el.innerHTML = '<div class="marca"><img src="../assets/logo-white.png" alt="Pret a Home" onerror="this.remove()"><div class="titulo">Logística</div></div>' +
    '<button type="button" class="lg-toggle" aria-controls="lg-links"></button>' +
    `<div class="links" id="lg-links"><a href="../inicio.html">← Inicio</a>${GRUPOS.map(grupo).join('')}<span class="sp"></span></div>` +
    `<div class="usuario"><span>${esc(perfil.nombre)}</span><a href="#" id="salir">Salir</a></div>`;
  document.body.classList.add('panel');
  document.body.prepend(el);

  // En la compu se recuerda si quedó contraído; en el celular arranca cerrado para dejar ver la pantalla.
  const boton = $('.lg-toggle', el);
  const poner = (abierto) => {
    el.classList.toggle('cerrado', !abierto);
    boton.setAttribute('aria-expanded', abierto);
    boton.setAttribute('aria-label', abierto ? 'Contraer el menú' : 'Expandir el menú');
    boton.title = boton.getAttribute('aria-label');
    boton.textContent = celular.matches ? (abierto ? '✕ Cerrar' : '☰ Menú') : (abierto ? '‹' : '☰');
  };
  const inicial = () => poner(celular.matches ? false : !leer(CERRADO, false));
  inicial();
  celular.addEventListener('change', inicial);
  boton.onclick = () => {
    const abrir = el.classList.contains('cerrado');
    if (!celular.matches) guardar(CERRADO, !abrir);
    poner(abrir);
  };
  $$('button[data-grupo]', el).forEach((b) => (b.onclick = () => {
    const abrir = b.getAttribute('aria-expanded') !== 'true';
    b.setAttribute('aria-expanded', abrir);
    const otros = leer(PLEGADOS, []).filter((g) => g !== b.dataset.grupo);
    guardar(PLEGADOS, abrir ? otros : [...otros, b.dataset.grupo]);
  }));
  $('#salir', el).onclick = (e) => { e.preventDefault(); salir(); };
}
