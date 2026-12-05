// logistica-lib.js — cuentas puras de las pantallas de Logística (sin red). Pruebas: reposicion/tests/logistica_lib_test.js

export const MARCA = { pret: 'Pret a Home', lavan: 'Casa Laván' };
export const CANAL = { ml: 'Mercado Libre', tn: 'Tienda Nube' };
export const AMBITO = { caba: 'CABA', gba: 'GBA', fuera: 'Fuera de CABA/GBA', desconocido: 'Zona sin identificar' };
export const ESTADO_PAQ = {
  listo: ['Sin asignar', 'warn'], asignado: ['Asignado', 'info'], en_reparto: ['En reparto', 'info'],
  entregado: ['Entregado', 'ok'], fallido: ['A reintentar', 'warn'], devuelto: ['Devuelto', 'bad'], fuera: ['Ya no está pendiente', ''],
};

// Los 48 barrios oficiales (los mismos de supabase/functions/logistica-sync/barrios_caba.json).
export const BARRIOS_CABA = ['Agronomía', 'Almagro', 'Balvanera', 'Barracas', 'Belgrano', 'Boedo', 'Caballito', 'Chacarita', 'Coghlan', 'Colegiales', 'Constitución', 'Flores', 'Floresta', 'La Boca', 'La Paternal', 'Liniers', 'Mataderos', 'Monserrat', 'Monte Castro', 'Nueva Pompeya', 'Núñez', 'Palermo', 'Parque Avellaneda', 'Parque Chacabuco', 'Parque Chas', 'Parque Patricios', 'Puerto Madero', 'Recoleta', 'Retiro', 'Saavedra', 'San Cristóbal', 'San Nicolás', 'San Telmo', 'Versalles', 'Villa Crespo', 'Villa Devoto', 'Villa General Mitre', 'Villa Lugano', 'Villa Luro', 'Villa Ortúzar', 'Villa Pueyrredón', 'Villa Real', 'Villa Riachuelo', 'Villa Santa Rita', 'Villa Soldati', 'Villa Urquiza', 'Villa del Parque', 'Vélez Sarsfield'];
/** Por debajo de esto un código postal está repartido entre barrios y no se usa solo (ver barrios.ts). */
export const SEGURIDAD_MINIMA = 60;

/** "1 paquete", "3 paquetes". */
export const cuantos = (n, uno = 'paquete', varios = `${uno}s`) => `${n} ${n === 1 ? uno : varios}`;

/** Los datos de un paquete: la base los puede devolver como objeto o como lista de uno. */
export const datosDe = (p) => (Array.isArray(p.logistica_paquete_datos) ? p.logistica_paquete_datos[0] : p.logistica_paquete_datos) || null;
export const visitaAbierta = (p) => (p.logistica_visitas || []).find((v) => v.resultado == null) || null;

/** Nombre del grupo para repartir: la zona configurada; si no tiene, el barrio; si no, el código postal. */
export function grupoDe(p, zonas) {
  const z = p.zona_id && zonas.find((x) => x.id === p.zona_id);
  if (z) return { clave: `z${z.id}`, nombre: z.nombre, zona: z };
  const nombre = p.barrio || (p.cp ? `CP ${p.cp}` : AMBITO[p.ambito] || 'Sin datos');
  return { clave: `s${nombre.toLowerCase()}`, nombre, zona: null };
}

/** Paquetes agrupados para asignar, de mayor a menor cantidad. */
export function agrupar(paquetes, zonas) {
  const g = new Map();
  for (const p of paquetes) {
    const k = grupoDe(p, zonas);
    if (!g.has(k.clave)) g.set(k.clave, { ...k, paquetes: [] });
    g.get(k.clave).paquetes.push(p);
  }
  return [...g.values()].sort((a, b) => b.paquetes.length - a.paquetes.length || a.nombre.localeCompare(b.nombre, 'es'));
}

// Dónde repartimos (config ambitos_reparto). Se carga al entrar a cada pantalla.
let ambitos = ['caba'];
export const setAmbitos = (a) => { ambitos = Array.isArray(a) && a.length ? a : ['caba']; };
export const dondeRepartimos = () => ambitos.map((a) => AMBITO[a]).join(' y ');

/** Lo que entra en el reparto: donde repartimos (o sin identificar) y todavía en el depósito. */
export const repartible = (p) => (p.ambito === 'desconocido' || (p.ambito !== 'fuera' && ambitos.includes(p.ambito))) && ['listo', 'asignado', 'fallido'].includes(p.estado);
/** Gran Buenos Aires mientras no repartimos ahí: se ve aparte, sin datos del comprador. */
export const gbaEnEspera = (p) => p.ambito === 'gba' && !ambitos.includes('gba') && ['listo', 'fallido'].includes(p.estado);

/** true si el paquete no apareció en la última sincronización (cancelado o despachado por otro). */
export const dejoDeFigurar = (p, ultimaSync) => !!ultimaSync && ['listo', 'asignado'].includes(p.estado) && Date.parse(p.visto_at) < Date.parse(ultimaSync);

export const sinUbicar = (p) => repartible(p) && (!datosDe(p) || datosDe(p).lat == null);

/**
 * Punto pegado desde Google Maps: "-34.60, -58.38" o un link que traiga @-34.60,-58.38 o ?q=-34.60,-58.38.
 * Devuelve { lat, lng } o null.
 */
export function leerPunto(texto) {
  const s = String(texto || '').trim();
  const m = s.match(/!3d(-\d+\.\d+)!4d(-\d+\.\d+)/) || s.match(/(?:@|[?&](?:q|query|ll)=)(-\d+\.\d+),\s*(-\d+\.\d+)/) || s.match(/^(-\d+\.\d+)\s*[,; ]\s*(-\d+\.\d+)$/);
  return m ? { lat: Number(m[1]), lng: Number(m[2]) } : null;
}

export const mapaDe = (d) => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(d?.lat != null ? `${d.lat},${d.lng}` : [d?.direccion, d?.localidad, 'Buenos Aires'].filter(Boolean).join(', '));

/** Barrios y códigos postales de lo pendiente que no están en ninguna zona, para agregarlos de un toque. */
export function sinZona(paquetes) {
  const g = new Map();
  for (const p of paquetes.filter((x) => repartible(x) && !x.zona_id && (x.barrio || x.cp))) {
    const k = p.barrio ? `n|${p.barrio.toLowerCase()}` : `c|${p.cp}`;
    if (!g.has(k)) g.set(k, { nombre: p.barrio || null, cp: p.barrio ? null : p.cp, ambito: p.ambito, n: 0 });
    g.get(k).n += 1;
  }
  return [...g.values()].sort((a, b) => b.n - a.n);
}
