// deno test reposicion/tests/ventas_rev_test.js
import { porRevendedor, sumarRev } from '../dashboard/proveedores/ventas-rev.js';

const igual = (a, b) => { if (a !== b) throw new Error(`esperaba ${b}, dio ${a}`); };
const f = (revendedor_id, precio, costo, vendido) => ({ revendedor_id, revendedor: 'R' + revendedor_id, ordenes: 1, unidades: 2, vendido, precio, costo, sin_dato: 0 });

Deno.test('rentabilidad = precio revendedor − costo; lo vendido por ellos no entra', () => {
  const t = sumarRev([f(1, 1250, 1000, 9000), f(2, '250', '200', '500')]);
  igual(t.rent, 300);
  igual(t.pct, 0.2);
  igual(t.vendido, 9500);
  igual(t.ordenes, 2);
});

Deno.test('sin ventas no inventa porcentaje', () => igual(sumarRev([]).pct, null));

Deno.test('por revendedor, de mayor a menor precio', () => {
  const r = porRevendedor([f(1, 100, 80, 200), f(2, 500, 400, 900), f(1, 100, 80, 200)]);
  igual(r.map((x) => x.nombre).join(), 'R2,R1');
  igual(r[1].rent, 40);
});

Deno.test('rentabilidad CP = lo que queda ÷ costo de producto', () => {
  const t = sumarRev([f(1, 1250, 1000, 9000)]);
  igual(t.pctCP, 0.25);
  igual(sumarRev([]).pctCP, null);
});
