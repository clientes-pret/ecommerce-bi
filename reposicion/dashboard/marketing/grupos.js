// Dashboard: ventas por grupo de productos (las categorías de la tienda y sus subcategorías). Sale de mkt_ventas_grupos().
import { sb, esc } from '../proveedores/app.js';
import { n0, pct, peso } from './mkt-lib.js';

const POR_VEZ = 8;

export async function ventasPorGrupo(caja) {
  const st = { dias: 30, abiertos: new Set(), todos: false };
  let filas = [];

  async function cargar() {
    const { data, error } = await sb.rpc('mkt_ventas_grupos', { p_dias: st.dias });
    if (error) throw error;
    filas = data;
  }
  const cab = () => `<div class="cab"><div><h2>Ventas por grupo de productos</h2><span class="muted">Categorías de la tienda · ${st.dias} días completos hasta ayer, contra los ${st.dias} anteriores. Tocá un grupo para ver sus subgrupos.</span></div>
    <div class="seg" role="group" aria-label="Período de ventas por grupo">${[7, 30].map((d) => `<button type="button" data-gd="${d}" aria-pressed="${st.dias === d}">${d} días</button>`).join('')}</div></div>`;

  function pintar() {
    const total = filas.find((f) => f.grupo === '');
    const grupos = filas.filter((f) => f.grupo !== '');
    if (!grupos.length) { caja.innerHTML = cab() + '<p class="muted" style="padding:6px 24px 18px">Los grupos todavía no están cargados: se completan solos en la próxima actualización de datos.</p>'; enganchar(); return; }
    const hijos = (padre) => grupos.filter((g) => { const n = g.grupo.split(' > '); return n.slice(0, -1).join(' > ') === padre; })
      .sort((a, b) => Number(b.ingresos) - Number(a.ingresos) || a.grupo.localeCompare(b.grupo, 'es'));
    const cambio = (a, b) => (Number(b) > 0 ? (Number(a) / Number(b) - 1) * 100 : null);
    const chip = (v) => (v == null ? '<span class="muted">—</span>' : `<span class="chip ${v >= 0 ? 'ok' : 'warn'}">${v >= 0 ? '+' : ''}${pct(v, 0)}</span>`);
    const fila = (g) => {
      const nivel = g.grupo.split(' > ').length - 1, sub = hijos(g.grupo), ab = st.abiertos.has(g.grupo);
      const u = Number(g.unidades), diasStock = u > 0 ? Math.round(Number(g.stock) / (u / st.dias)) : null;
      const nombre = g.grupo.split(' > ').pop();
      return `<tr><td><div style="padding-left:${nivel * 18}px">${sub.length ? `<button type="button" class="mk-grupo" data-g="${esc(g.grupo)}" aria-expanded="${ab}"><span class="f">${ab ? '▾' : '▸'}</span>${esc(nombre)}</button>` : `<span style="padding-left:16px">${esc(nombre)}</span>`}
          <div class="muted small" style="padding-left:16px">${n0(g.con_ventas)} de ${n0(g.productos)} productos vendieron · <a href="precios.html?g=${encodeURIComponent(g.grupo)}">precios</a></div></div></td>
        <td class="r">${n0(g.unidades)}</td><td class="r"><b>${peso(g.ingresos)}</b></td><td class="r">${total && Number(total.ingresos) ? pct(Number(g.ingresos) / Number(total.ingresos) * 100, 0) : '—'}</td>
        <td class="r">${chip(cambio(g.ingresos, g.ingresos_antes))}</td><td class="r">${g.visitas == null ? '—' : n0(g.visitas)}</td><td class="r">${Number(g.visitas) ? pct(u / Number(g.visitas) * 100, 2) : '—'}</td>
        <td class="r">${n0(g.stock)}</td><td class="r">${diasStock == null ? '—' : n0(diasStock)}</td></tr>${ab ? sub.map(fila).join('') : ''}`;
    };
    const raices = hijos('');
    const visibles = st.todos ? raices : raices.slice(0, POR_VEZ);
    caja.innerHTML = cab() + `<div class="scroll"><table><thead><tr><th>Grupo</th><th class="r">Unidades</th><th class="r">Ventas</th><th class="r">% de la tienda</th><th class="r">Ventas vs. antes</th><th class="r">Visitas</th><th class="r">Conversión</th><th class="r">Stock</th><th class="r" title="Cuántos días alcanza el stock al ritmo de venta del período">Días de stock</th></tr></thead><tbody>
      ${visibles.map(fila).join('')}
      ${total ? `<tr style="font-weight:600"><td>Toda la tienda</td><td class="r">${n0(total.unidades)}</td><td class="r">${peso(total.ingresos)}</td><td class="r">100 %</td><td class="r">${chip(cambio(total.ingresos, total.ingresos_antes))}</td><td class="r">${total.visitas == null ? '—' : n0(total.visitas)}</td><td class="r">${Number(total.visitas) ? pct(Number(total.unidades) / Number(total.visitas) * 100, 2) : '—'}</td><td class="r">${n0(total.stock)}</td><td class="r">${Number(total.unidades) ? n0(Math.round(Number(total.stock) / (Number(total.unidades) / st.dias))) : '—'}</td></tr>` : ''}
      </tbody></table></div>
      <div class="mk-pie"><span>Ventas a precio de promoción, antes del descuento por transferencia. Un producto cuenta en todos sus grupos: los grupos no se suman entre sí.</span>
      ${raices.length > POR_VEZ ? `<button type="button" class="btn sm" id="gtodos">${st.todos ? 'Ver menos' : `Ver los ${raices.length} grupos`}</button>` : ''}</div>`;
    enganchar();
  }

  function enganchar() {
    caja.querySelectorAll('[data-g]').forEach((b) => { b.onclick = () => { const g = b.dataset.g; st.abiertos.has(g) ? st.abiertos.delete(g) : st.abiertos.add(g); pintar(); }; });
    caja.querySelectorAll('[data-gd]').forEach((b) => { b.onclick = async () => { st.dias = Number(b.dataset.gd); await intentar(); }; });
    const t = caja.querySelector('#gtodos');
    if (t) t.onclick = () => { st.todos = !st.todos; pintar(); };
  }
  // Si falta la migración, esta parte avisa y el resto del Dashboard sigue andando.
  async function intentar() {
    try { await cargar(); pintar(); }
    catch { caja.innerHTML = cab() + '<p class="muted" style="padding:6px 24px 18px">No pude leer las ventas por grupo.</p>'; enganchar(); }
  }
  await intentar();
}
