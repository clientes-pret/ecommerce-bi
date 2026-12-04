// Ordena las respuestas vigentes de los proveedores (prov_saldo): con fecha, sin fecha y "no tengo".
// No escribe nada. Pruebas: deno test reposicion/tests/compromisos_test.js

const sumarDias = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const diaAR = (ts) => new Date(Date.parse(ts) - 3 * 3600000).toISOString().slice(0, 10);

/** saldo: filas de prov_saldo. ingresos: subas de stock detectadas. hoy: 'AAAA-MM-DD'. */
export function compromisos(saldo, ingresos, hoy) {
  const porSku = new Map();
  for (const g of ingresos) {
    if (g.estado === 'descartado' || !(g.unidades > 0)) continue;
    if (!porSku.has(g.sku)) porSku.set(g.sku, []);
    porSku.get(g.sku).push(g);
  }
  const fechas = [], sinfecha = [], notiene = [];
  for (const f of saldo) {
    const r = f.respuesta;
    if (!r || r.vieja) continue;                       // sin respuesta, o contestó antes de que actualizáramos el pedido
    if (r.no_entrega) { notiene.push(f); continue; }
    const dia = diaAR(r.creado_at);
    const entro = (porSku.get(f.sku) || []).filter((g) => g.fecha > dia).reduce((s, g) => s + g.unidades, 0);
    // "Llegó": entró al menos lo comprometido (si no dijo cuánto, lo que tenía pendiente) desde que contestó.
    const meta = r.unidad === 'bultos' ? 0 : r.cantidad || f.pend_u;
    const llego = meta > 0 && entro >= meta;
    if (!r.fecha) { sinfecha.push({ ...f, entro, llego }); continue; }
    const estado = r.fecha < hoy ? (llego ? 'llegada' : 'vencida') : r.fecha <= sumarDias(hoy, 7) ? 'semana' : 'despues';
    fechas.push({ ...f, entro, llego, estado });
  }
  return { fechas, sinfecha, notiene };
}
