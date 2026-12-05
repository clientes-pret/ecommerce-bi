// deno test reposicion/tests/logistica_lib_test.js
import { agrupar, dejoDeFigurar, gbaEnEspera, leerPunto, repartible, setAmbitos, sinUbicar, sinZona } from '../dashboard/logistica/logistica-lib.js';

function igual(a, b) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
}
const p = (x) => ({ estado: 'listo', ambito: 'caba', zona_id: null, barrio: null, cp: null, logistica_paquete_datos: { lat: -34.6 }, ...x });

Deno.test('agrupa por zona, barrio o código postal', () => {
  const zonas = [{ id: 1, nombre: 'Palermo', extra: 0 }];
  const g = agrupar([p({ zona_id: 1 }), p({ zona_id: 1 }), p({ barrio: 'Caballito' }), p({ cp: '1425' })], zonas);
  igual(g.map((x) => [x.nombre, x.paquetes.length]), [['Palermo', 2], ['Caballito', 1], ['CP 1425', 1]]);
});

Deno.test('qué se reparte, qué falta ubicar y qué dejó de figurar', () => {
  igual([repartible(p({})), repartible(p({ ambito: 'fuera' })), repartible(p({ estado: 'fuera' }))], [true, false, false]);
  igual([sinUbicar(p({})), sinUbicar(p({ logistica_paquete_datos: null })), sinUbicar(p({ logistica_paquete_datos: [{ lat: null }] }))], [false, true, true]);
  const sync = '2026-12-05T12:00:00Z';
  igual(dejoDeFigurar(p({ estado: 'asignado', visto_at: '2026-12-05T11:00:00Z' }), sync), true);
  igual(dejoDeFigurar(p({ estado: 'asignado', visto_at: '2026-12-05T12:00:05Z' }), sync), false);
  igual(dejoDeFigurar(p({ estado: 'en_reparto', visto_at: '2026-12-05T11:00:00Z' }), sync), false);
});

Deno.test('punto pegado desde Google Maps', () => {
  const r = { lat: -34.6037, lng: -58.3816 };
  igual(leerPunto('-34.6037, -58.3816'), r);
  igual(leerPunto('https://www.google.com/maps/place/x/@-34.6037,-58.3816,17z'), r);
  igual(leerPunto('https://www.google.com/maps/place/x/@-34.1,-58.1,17z/data=!3d-34.6037!4d-58.3816'), r);
  igual(leerPunto('https://maps.google.com/?q=-34.6037,-58.3816'), r);
  igual(leerPunto('Calle Falsa 123'), null);
});

Deno.test('barrios sin zona', () => {
  const r = sinZona([p({ barrio: 'Caballito' }), p({ barrio: 'caballito' }), p({ cp: '1425' }), p({ zona_id: 2, barrio: 'X' })]);
  igual(r.map((x) => [x.nombre, x.cp, x.n]), [['Caballito', null, 2], [null, '1425', 1]]);
});

Deno.test('arrancando por CABA, Gran Buenos Aires queda aparte hasta activarlo', () => {
  const [caba, gba, sin] = [p({}), p({ ambito: 'gba' }), p({ ambito: 'desconocido' })];
  igual([caba, gba, sin].map(repartible), [true, false, true]);
  igual(gbaEnEspera(gba), true);
  setAmbitos(['caba', 'gba']);
  igual([repartible(gba), gbaEnEspera(gba)], [true, false]);
  setAmbitos(null);
  igual(repartible(gba), false);
});
