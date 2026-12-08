// Menú de la plataforma Generador de Publicaciones ML (generador de kits y de cuotas). Misma sesión y estilo que el resto.
import { $, esc, salir } from '../proveedores/app.js';

const GRUPOS = [
  ['Generador de kits', [['propuesta', 'index.html', 'Propuestas'], ['publicada', 'index.html?vista=publicada', 'Publicados'], ['descartada', 'index.html?vista=descartada', 'Descartados']]],
  ['Generador de cuotas', [['faltantes', 'cuotas.html', 'Faltantes'], ['hechas', 'cuotas.html?vista=publicadas', 'Publicadas']]],
];

export function menu(perfil, activa) {
  const el = document.createElement('nav');
  el.className = 'side';
  el.setAttribute('aria-label', 'Generador de Publicaciones ML');
  const link = ([k, href, texto]) => `<a href="${href}" data-menu="${k}" class="sub${k === activa ? ' on' : ''}"${k === activa ? ' aria-current="page"' : ''}>${texto}</a>`;
  el.innerHTML = '<div class="marca"><img src="../assets/logo-white.png" alt="Pret a Home" onerror="this.remove()"><div class="titulo">Generador de Publicaciones ML</div></div>' +
    '<div class="links"><a href="../inicio.html">← Inicio</a>' +
    GRUPOS.map(([titulo, items]) => `<div class="grupo" style="cursor:default">${titulo}</div>${items.map(link).join('')}`).join('') +
    `<span class="sp"></span></div><div class="usuario"><span>${esc(perfil.nombre)}</span><a href="#" id="salir">Salir</a></div>`;
  document.body.classList.add('panel');
  document.body.prepend(el);
  $('.links', el).scrollLeft = Math.max(0, $('a.on', el).offsetLeft - 24);
  $('#salir').onclick = (e) => { e.preventDefault(); salir(); };
}
