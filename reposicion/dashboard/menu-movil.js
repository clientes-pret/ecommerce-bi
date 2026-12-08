// menu-movil.js — menú hamburguesa en el celular para TODOS los sistemas (8/12/2026, pedido del usuario: la fila de
// botones que se deslizaba era incómoda). Un solo lugar: le agrega el botón a cualquier menú lateral que aparezca
// (nav.side del panel y nav.rm-side de Reposición) y trae sus propios estilos. En la compu no cambia nada.
// Lo cargan proveedores/app.js (lo usan casi todos los sistemas) y renderNav() de app.js (Reposición).

const ESTILOS = `
.mm-boton { display: none; }
@media screen and (max-width: 760px) {
  body.panel { align-content: flex-start; }
  nav.mm { position: static; flex-wrap: wrap; }
  nav.mm .mm-boton { display: inline-flex; flex: none; order: 0; align-items: center; justify-content: center; width: 44px; height: 44px; min-height: 44px; padding: 0; border: 0; border-radius: 10px; background: rgba(255,255,255,.1); color: #fff; font: inherit; font-size: 22px; line-height: 1; cursor: pointer; }
  nav.mm .lg-toggle { display: none; }
  nav.mm :is(.links, .rm-links) { display: none; }

  nav.mm.mm-abierto.mm-abierto { position: fixed; inset: 0; z-index: 5000; width: auto; max-width: none; height: 100%; align-content: flex-start; overflow-y: auto; overscroll-behavior: contain; }
  nav.mm.mm-abierto.mm-abierto :is(.links, .rm-links) { display: flex; flex-direction: column; order: 3; width: 100%; margin: 0; padding: 12px 0 32px; gap: 2px; overflow: visible; }
  nav.mm.mm-abierto, nav.mm.mm-abierto * { box-sizing: border-box; }
  nav.mm.mm-abierto :is(.links, .rm-links) a { display: flex; flex: none; align-items: center; align-self: stretch; width: auto; min-height: 46px; margin: 0; padding: 10px 12px; border-radius: 8px; background: none; color: var(--side-ink); font-size: 16px; }
  nav.mm.mm-abierto :is(.links, .rm-links) a:is(.sub, .rm-sub) { padding-left: 30px; }
  nav.mm.mm-abierto :is(.links, .rm-links) a.on.on { background: var(--brand, var(--accent)); color: #fff; font-weight: 600; }
  nav.mm.mm-abierto :is(.links, .rm-links) a.reg { justify-content: center; margin-top: 8px; background: #fff; color: var(--ink); font-weight: 600; }
  nav.mm.mm-abierto :is(button.grupo, button.rm-grupo) { display: flex; flex: none; align-items: center; justify-content: space-between; width: 100%; min-height: 46px; margin: 0; padding: 10px 12px; color: var(--side-ink); font-size: 16px; font-weight: 600; letter-spacing: 0; text-transform: none; }
  nav.mm.mm-abierto div:is(.grupo, .rm-sec) { display: block; padding: 18px 12px 4px; }
  nav.mm.mm-abierto :is(.items, .rm-items) { display: flex; flex-direction: column; gap: 2px; }
  nav.mm.mm-abierto :is(button.grupo, button.rm-grupo)[aria-expanded="false"] + :is(.items, .rm-items) { display: none; }
  body:has(> nav.mm-abierto) { overflow: hidden; }
}`;

function preparar(nav) {
  const links = nav.querySelector('.links, .rm-links');
  if (!links || nav.classList.contains('mm')) return;
  nav.classList.add('mm');
  const boton = document.createElement('button');
  boton.type = 'button';
  boton.className = 'mm-boton';
  const poner = (abierto) => {
    nav.classList.toggle('mm-abierto', abierto);
    boton.setAttribute('aria-expanded', String(abierto));
    boton.setAttribute('aria-label', abierto ? 'Cerrar el menú' : 'Abrir el menú');
    boton.textContent = abierto ? '✕' : '☰';
    if (abierto) nav.scrollTop = 0;
  };
  poner(false);
  boton.addEventListener('click', () => poner(!nav.classList.contains('mm-abierto')));
  // Al elegir una pantalla se cierra (algunas cambian de vista sin recargar).
  links.addEventListener('click', (e) => { if (e.target.closest('a')) poner(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') poner(false); });
  nav.prepend(boton);
}

function buscar() {
  document.querySelectorAll('body > nav.side, body > nav.rm-side').forEach(preparar);
}

if (typeof document !== 'undefined' && !document.getElementById('mm-estilos')) {
  const estilos = document.createElement('style');
  estilos.id = 'mm-estilos';
  estilos.textContent = ESTILOS;
  document.head.appendChild(estilos);
  const empezar = () => { buscar(); new MutationObserver(buscar).observe(document.body, { childList: true }); };
  if (document.body) empezar(); else document.addEventListener('DOMContentLoaded', empezar);
}
