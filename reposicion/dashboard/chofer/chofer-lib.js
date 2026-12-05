// chofer-lib.js — cuentas puras de la app del chofer (sin red ni pantalla). Pruebas: reposicion/tests/chofer_lib_test.js

export const MARCA = { pret: 'Pret a Home', lavan: 'Casa Laván' };
export const DOMINIO = 'choferes.pretahome.invalid';
export const emailDe = (usuario) => `${String(usuario).trim().toLowerCase()}@${DOMINIO}`;

export const MOTIVOS = {
  no_habia_nadie: 'No había nadie', direccion_incorrecta: 'Dirección incorrecta', rechazado: 'Lo rechazaron',
  sin_dni: 'No quisieron dar el DNI', otro: 'Otro motivo',
};
export const llevaFoto = (motivo) => motivo === 'no_habia_nadie' || motivo === 'direccion_incorrecta';

/** Lo leído de la etiqueta, como lo guarda la base. El QR de Mercado Libre trae {"id": número de envío}. */
export function leerCodigo(texto) {
  const s = String(texto || '').trim();
  if (s.startsWith('{')) {
    const m = s.match(/"id"\s*:\s*"?(\d{6,})/);
    if (m) return `ml|${m[1]}`;
  }
  return s.replace(/^#/, '');
}

/** true si lo leído (o escrito a mano) corresponde a la parada. */
export function esDeLaParada(parada, texto) {
  const c = leerCodigo(texto);
  return !!c && (c === parada.codigo || c === parada.venta || (!!parada.externo && c === parada.externo));
}

const punto = (p) => (p?.datos?.lat != null && p.datos.lng != null ? [p.datos.lat, p.datos.lng] : null);
function distancia(a, b) {
  const k = Math.cos((a[0] * Math.PI) / 180);
  return Math.hypot(a[0] - b[0], (a[1] - b[1]) * k);
}

/**
 * Recorrido por el vecino más cercano, desde el depósito (o desde la primera parada ubicada si no está cargado).
 * Las paradas sin ubicación van al final, en el orden en que venían.
 */
export function ordenarPorCercania(paradas, desde) {
  const libres = paradas.filter(punto), sinPunto = paradas.filter((p) => !punto(p)), ruta = [];
  let aca = desde?.lat != null ? [desde.lat, desde.lng] : null;
  while (libres.length) {
    let i = 0;
    if (aca) for (let j = 1; j < libres.length; j++) if (distancia(aca, punto(libres[j])) < distancia(aca, punto(libres[i]))) i = j;
    const [p] = libres.splice(i, 1);
    ruta.push(p);
    aca = punto(p);
  }
  return [...ruta, ...sinPunto];
}

/** Mueve un elemento de una posición a otra, sin tocar la lista original. */
export function mover(lista, de, a) {
  const r = [...lista];
  const [x] = r.splice(de, 1);
  r.splice(Math.max(0, Math.min(a, r.length)), 0, x);
  return r;
}

/** Número para wa.me de un celular argentino; null si no parece un teléfono. */
export function numeroWhatsApp(telefono) {
  let d = String(telefono || '').replace(/\D/g, '').replace(/^00/, '');
  if (d.startsWith('54')) d = d.slice(2);
  d = d.replace(/^0/, '');
  if (d.length === 11 && d.startsWith('9')) d = d.slice(1);
  if (d.length === 12) { // quedó el 15 entre la característica y el número
    const i = [2, 3, 4].find((k) => d.slice(k, k + 2) === '15');
    if (i) d = d.slice(0, i) + d.slice(i + 2);
  }
  return d.length === 10 ? `549${d}` : null;
}

export function mensajeWhatsApp(plantilla, { comprador, chofer, marca, ventana }) {
  const nombre = String(comprador || '').trim().split(/\s+/)[0] || '';
  const datos = { nombre, chofer, marca: MARCA[marca] || '', desde: ventana?.desde || '', hasta: ventana?.hasta || '' };
  return String(plantilla || '').replace(/\{(nombre|chofer|marca|desde|hasta)\}/g, (_, k) => datos[k]);
}

export function linkWhatsApp(parada, rec) {
  const n = numeroWhatsApp(parada.datos?.telefono);
  if (!n) return null;
  const texto = mensajeWhatsApp(rec.mensaje, { comprador: parada.datos.comprador, chofer: rec.chofer, marca: parada.marca, ventana: rec.ventana });
  return `https://wa.me/${n}?text=${encodeURIComponent(texto)}`;
}

const destino = (d) => (d?.lat != null ? `${d.lat},${d.lng}` : [d?.direccion, d?.localidad, 'Buenos Aires'].filter(Boolean).join(', '));
export const linkMaps = (d) => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destino(d))}`;
export const linkWaze = (d) => (d?.lat != null ? `https://waze.com/ul?ll=${d.lat}%2C${d.lng}&navigate=yes` : `https://waze.com/ul?q=${encodeURIComponent(destino(d))}&navigate=yes`);

export const dniValido = (v) => /^\d{7,9}$/.test(String(v || '').replace(/[.\s-]/g, ''));
export const diaMes = (f) => (f ? `${f.slice(8, 10)}/${f.slice(5, 7)}` : '');
