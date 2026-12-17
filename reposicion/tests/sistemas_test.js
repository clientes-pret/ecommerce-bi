// Correr: deno test reposicion/tests/sistemas_test.js
import { puede, sistemaDePagina, SISTEMAS } from '../dashboard/sistemas.js';
import { SISTEMAS as DEL_SERVIDOR } from '../../supabase/functions/usuarios-api/logic.ts';

const igual = (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`); };

Deno.test('cada página pertenece a su sistema', () => {
  const casos = [['proveedores/cashflow', 'gestion'], ['proveedores/recepcion', 'gestion'], ['proveedores/recibir', 'recepcion'], ['proveedores/stock', 'reposicion'],
    ['proveedores/usuarios', null], ['operaciones/mercadolibre', 'mercadolibre'], ['operaciones/empaquetado', 'operaciones'], ['kits/index', 'kits'],
    ['logistica/zonas', 'logistica'], ['ingreso/index', 'ingreso'], ['marketing/tareas', 'marketing'], ['usuarios/index', null]];
  for (const [r, s] of casos) igual([r, sistemaDePagina(`/ecommerce-bi/${r}.html`)], [r, s]);
});

Deno.test('dueño y admin ven todo; el resto solo lo tildado', () => {
  igual(puede({ rol: 'admin' }, null), true);
  igual(puede({ rol: 'mercadolibre', sistemas: ['mercadolibre', 'revendedores'] }, 'revendedores'), true);
  igual(puede({ rol: 'mercadolibre', sistemas: [] }, 'mercadolibre'), false);
  igual(puede({ rol: 'equipo', sistemas: ['kits'] }, null), false);
  igual(puede(null, 'kits'), false);
});

Deno.test('la pantalla y el servidor ofrecen los mismos sistemas', () => igual(SISTEMAS.map(([k]) => k), DEL_SERVIDOR));
