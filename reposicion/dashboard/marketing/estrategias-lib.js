// Datos que comparten las pantallas de estrategias de precio (estrategias.html y precios.html).
import { sb, esc, leerTodo } from '../proveedores/app.js';
import { CONFIG_BASE, claveMedio, nombreMedio, peorMedio, factor } from './precios-calc.js';
import { pct } from './mkt-lib.js';

export const DECIDE = { semaforo: 'Según el semáforo', minimo: 'Siempre la mínima', medio: 'El punto medio', maximo: 'Siempre la máxima' };

// {medios: [{medio, cuotas, pct, ventas, monto}], publicidad: % de las ventas o null, estrategias: [...]}
export async function cargarBase() {
  const [c, p, e] = await Promise.all([sb.rpc('mkt_comisiones'), sb.rpc('mkt_publicidad_pct'),
    sb.from('mkt_estrategias').select('id,nombre,config,actualizada_at').order('nombre')]);
  if (c.error) throw c.error;
  if (e.error) throw e.error;
  const medios = c.data.map((m) => ({ ...m, pct: Number(m.pct), ventas: Number(m.ventas), monto: Number(m.monto) }));
  return { medios, publicidad: p.error || p.data == null ? null : Number(p.data),
    estrategias: e.data.map((x) => ({ ...x, config: { ...CONFIG_BASE, ...x.config } })) };
}
export const cargarAsignaciones = async () => new Map((await leerTodo('mkt_estrategia_productos', 'product_id,estrategia_id', ['product_id']))
  .map((r) => [r.product_id, r.estrategia_id]));

// "Ganancia 15 a 40 % sobre el costo · según el semáforo · lista para mostrar 20 % OFF"
export function resumenConfig(cfg) {
  const lista = cfg.lista_modo === 'actual' ? 'lista fija (la de la tienda)' : cfg.lista_modo === 'mult' ? `lista = costo × ${String(cfg.mult_lista).replace('.', ',')}` : `lista para mostrar ${cfg.off_pct} % OFF`;
  const auto = (cfg.auto ? ' · reajuste automático cada 5 días' : '') + (cfg.sin_tope ? ' · sin tope por vuelta' : '');
  if (cfg.referencia === 'ml') return `${String(cfg.ml_pct).replace('.', ',')} % debajo de Mercado Libre (tarjeta vs. cuotas, tachado vs. Clásica) · nunca menos de ${cfg.roi_min} % de ganancia · sin cuotas en ML: por costo (${cfg.roi_min} a ${cfg.roi_max} %)${auto}`;
  return `Ganancia ${cfg.roi_min} a ${cfg.roi_max} % sobre el costo · ${DECIDE[cfg.decide].toLowerCase()} · ${lista}${auto}`;
}

// Frase que explica qué forma de pago está mandando el precio.
export function fraseP(cfg, medios) {
  const peor = peorMedio(medios, cfg);
  if (!peor) return '';
  const t = medios.find((m) => m.medio === 'Transferencia' && (!cfg.medios || cfg.medios.includes(claveMedio(m))));
  const extra = t && claveMedio(t) !== claveMedio(peor.m) ? ` Por transferencia (con ${cfg.transfer_off} % off) queda ${esc(pct(factor(t, cfg) * 100, 1))} del precio.` : '';
  return `La forma de pago que menos te deja es <b>${esc(nombreMedio(peor.m))}</b>: te queda ${esc(pct(peor.f * 100, 1))} del precio promocional. El precio se arma para que ahí se cumpla la ganancia.${extra}`;
}
