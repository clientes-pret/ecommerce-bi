import { assertEquals as eq, assert } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { leerCodigo, esDeLaParada, ordenarPorCercania, mover, numeroWhatsApp, mensajeWhatsApp, linkWhatsApp, dniValido, emailDe } from '../dashboard/chofer/chofer-lib.js';

Deno.test('lee el código de la etiqueta de Mercado Libre, de Tiendanube o escrito a mano', () => {
  eq(leerCodigo('{"id":"46012345678","sender_id":123456}'), 'ml|46012345678');
  eq(leerCodigo('{"id":46012345678,"t":"lm"}'), 'ml|46012345678');
  eq(leerCodigo(' tn|pret|53420 '), 'tn|pret|53420');
  eq(leerCodigo('#53420'), '53420');
  const p = { codigo: 'ml|46012345678', venta: '2000019876206400', externo: '46012345678' };
  assert(esDeLaParada(p, '{"id":"46012345678"}'));
  assert(esDeLaParada(p, '2000019876206400'));
  assert(esDeLaParada(p, '46012345678'));
  assert(!esDeLaParada(p, '53420'));
  assert(!esDeLaParada(p, ''));
});

Deno.test('ordena por cercanía desde el depósito y deja al final lo que no tiene ubicación', () => {
  const p = (n, lat, lng) => ({ n, datos: { lat, lng } });
  const l = [p('lejos', -34.80, -58.30), p('sin', null, null), p('cerca', -34.60, -58.43), p('medio', -34.65, -58.40)];
  eq(ordenarPorCercania(l, { lat: -34.59, lng: -58.44 }).map((x) => x.n), ['cerca', 'medio', 'lejos', 'sin']);
  eq(ordenarPorCercania(l, null).map((x) => x.n), ['lejos', 'medio', 'cerca', 'sin']);
  eq(mover([1, 2, 3, 4], 3, 0), [4, 1, 2, 3]);
  eq(mover([1, 2, 3], 0, 9), [2, 3, 1]);
});

Deno.test('arma el número y el mensaje de WhatsApp', () => {
  for (const t of ['+541167547311', '+54 9 11 6754-7311', '011 15 6754 7311', '11 6754 7311', '5491167547311']) eq(numeroWhatsApp(t), '5491167547311', t);
  eq(numeroWhatsApp('0221 15 456 7890'), '5492214567890');
  eq(numeroWhatsApp('4567'), null);
  eq(numeroWhatsApp(null), null);
  eq(mensajeWhatsApp('Hola {nombre}, soy {chofer}, de {marca}: {desde} a {hasta}', { comprador: 'Ana María Pérez', chofer: 'Mauro', marca: 'lavan', ventana: { desde: '12:00', hasta: '20:00' } }),
    'Hola Ana, soy Mauro, de Casa Laván: 12:00 a 20:00');
  eq(linkWhatsApp({ datos: { telefono: null } }, {}), null);
});

Deno.test('DNI y usuario', () => {
  assert(dniValido('30.123.456') && dniValido('9123456'));
  assert(!dniValido('123') && !dniValido('30a23456'));
  eq(emailDe(' Mauro '), 'mauro@choferes.pretahome.invalid');
});
