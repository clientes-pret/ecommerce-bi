// reposicion/dashboard/proveedores/rentab-cp.js — cómo se ve «Rentab. CP» (ganancia ÷ costo de producto) en los
// scorecards de las marcas y de revendedores. Columna resaltada: fondo verde suave, número en una pastilla y una barra
// que se llena según el porcentaje (llena = 50 % o más). La barra es solo visual: no marca ningún umbral de negocio.
// La columna queda fija al borde derecho de la tabla, así se ve aunque la tabla tenga que desplazarse.
// Sin imports, así los tests de Deno pueden importar ventas-rev.js sin navegador.

const CSS = `
th.cp,td.cp{position:sticky;right:0;z-index:1;box-shadow:-6px 0 8px -6px rgba(0,0,0,.18)}
th.cp{background:var(--ok-bg,#E3F3E9);color:var(--ok,#1F6F43);border-left:2px solid var(--ok,#1F6F43);border-top-left-radius:8px;border-top-right-radius:8px}
th.cp small{display:block;font-weight:500;font-size:10.5px;opacity:.8;text-transform:none;letter-spacing:0}
td.cp{background:#F2F8F4;border-left:2px solid var(--ok,#1F6F43)}
.cp-val{display:inline-flex;flex-direction:column;align-items:flex-end;gap:4px;min-width:74px}
.cp-pill{display:inline-block;padding:3px 10px;border-radius:999px;font-weight:800;font-size:14px;background:var(--ok,#1F6F43);color:#fff;line-height:1.3}
.cp-pill.neg{background:var(--bad,#B42318)}
.cp-bar{width:100%;height:4px;border-radius:2px;background:rgba(31,111,67,.15);overflow:hidden}
.cp-bar i{display:block;height:100%;background:var(--ok,#1F6F43);border-radius:2px}
.cp-card{display:flex;justify-content:space-between;align-items:center;gap:12px;background:var(--ok-bg,#E3F3E9);border:1px solid rgba(31,111,67,.25);border-radius:10px;padding:8px 12px;margin:0 0 10px}
.cp-card .l{font-size:12px;color:var(--ok,#1F6F43);font-weight:700}
.cp-card .l small{display:block;font-weight:500;opacity:.8}
.cp-card .cp-val{min-width:110px}`;

if (globalThis.document && !document.getElementById('rentab-cp-css')) {
  const s = document.createElement('style');
  s.id = 'rentab-cp-css';
  s.textContent = CSS;
  document.head.appendChild(s);
}

export const CP_TITULO = 'Rentab. CP';
export const CP_AYUDA = 'Lo que queda ÷ costo de producto. Misma base en Pret a Home, Casa Laván y Revendedores: se comparan directo.';
export const cpTh = () => `<th scope="col" class="r cp" title="${CP_AYUDA}">★ ${CP_TITULO}<small>sobre costo</small></th>`;

// p = proporción (0,285 = 28,5 %) o null.
export function cpValor(p) {
  if (p == null) return '—';
  const txt = (p * 100).toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' %';
  const lleno = Math.max(0, Math.min(1, p / 0.5)) * 100;
  return `<span class="cp-val"><span class="cp-pill${p < 0 ? ' neg' : ''}">${txt}</span><span class="cp-bar"><i style="width:${lleno.toFixed(0)}%"></i></span></span>`;
}

// Recuadro resaltado para las tarjetas del celular. `contenido` ya viene armado (cpValor o un aviso).
export const cpTarjeta = (contenido) => `<div class="cp-card" title="${CP_AYUDA}"><div class="l">★ ${CP_TITULO}<small>sobre costo de producto</small></div>${contenido}</div>`;
