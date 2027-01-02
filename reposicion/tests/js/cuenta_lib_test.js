import { lineasOC, resumirCuenta } from '../../dashboard/revendedores/cuenta-lib.js';

function igual(a, b) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
}
const v = (ml_order_id, cantidad, precio_unitario, precio_mayorista, estado = 'descontada', creado_at = 'S1', recibido_ml = null) => ({ ml_order_id, cantidad, precio_unitario, precio_mayorista, estado, creado_at, recibido_ml });

Deno.test('total: vendido, recibido de ML, costo y semanas', () => {
  const r = resumirCuenta(
    [v(1, 1, 26469, 15881, 'descontada', 'S1', 19000.5), v(2, 2, 13214, 7928, 'descontada', 'S1', '18000'), v(3, 1, 40625, 24375, 'cancelada'), v(4, 1, 999, 500, 'sombra', 'S0'), v(5, 1, 10000, null)],
    [{ fecha: 'S2', monto: '5000' }], (x) => x, (x) => x,
  );
  const t = r.total;
  igual([t.ordenes, t.unidades, t.vendido, t.recibido, t.sinRecibido, t.costo, t.sinCosto, t.pagado], [3, 4, 62897, 37000.5, 1, 31737, 1, 5000]);
  // La semana solo con cancelada/simulada no aparece; la del pago sí.
  igual(r.semanas.map((w) => w.k), ['S2', 'S1']);
});

Deno.test('lineasOC: agrupa por producto y precio, solo confirmadas de esa semana', () => {
  const w = (sku, titulo, cantidad, precio_mayorista, estado = 'descontada', creado_at = 'S1') => ({ ml_order_id: 1, sku, titulo, cantidad, precio_mayorista, estado, creado_at });
  const r = lineasOC([
    w('B', 'Sábana', 1, 1000), w('B', 'Sábana', 2, 1000), w('B', 'Sábana', 1, 1200), w('A', 'Almohada', 1, 500),
    w('C', 'Cubiertos', 3, null), w('A', 'Almohada', 5, 500, 'cancelada'), w('A', 'Almohada', 7, 500, 'descontada', 'S2'),
  ], 'S1', (x) => x);
  igual(r.lineas.map((l) => [l.sku, l.cantidad, l.precio, l.subtotal]), [['A', 1, 500, 500], ['B', 3, 1000, 3000], ['B', 1, 1200, 1200]]);
  igual([r.unidades, r.total, r.sinPrecio.length, r.sinPrecio[0].cantidad], [5, 4700, 1, 3]);
});

Deno.test("mesesOC: una orden por mes, del más nuevo al más viejo, con el total de las ventas confirmadas", async () => {
  const { mesesOC, finDeMes } = await import("../../dashboard/revendedores/cuenta-lib.js");
  const v = (creado_at, sku, cantidad, precio_mayorista, estado = "descontada") => ({ creado_at, sku, titulo: sku, cantidad, precio_mayorista, estado });
  const m = mesesOC([
    v("2026-11-30", "A", 1, 100), v("2026-12-01", "A", 2, 100), v("2026-12-31", "A", 1, 100), v("2026-12-15", "A", 1, 120),
    v("2026-12-10", "B", 3, null), v("2026-12-10", "C", 9, 50, "cancelada"), v("2027-01-01", "C", 1, 50),
  ], (d) => d.slice(0, 7));
  if (m.map((x) => x.nombre).join() !== "Enero 2027,Diciembre 2026,Noviembre 2026") throw new Error("meses: " + m.map((x) => x.nombre));
  const dic = m[1].oc;
  if (dic.total !== 420 || dic.unidades !== 4 || dic.lineas.length !== 2 || dic.sinPrecio.length !== 1) throw new Error(JSON.stringify(dic));
  if (finDeMes("2026-12") !== "2026-12-31" || finDeMes("2028-02") !== "2028-02-29") throw new Error("fin de mes");
});
