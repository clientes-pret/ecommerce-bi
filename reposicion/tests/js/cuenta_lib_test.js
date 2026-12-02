import { resumirCuenta } from '../../dashboard/revendedores/cuenta-lib.js';

function igual(a, b) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
}
const v = (ml_order_id, cantidad, precio_unitario, precio_mayorista, estado = 'descontada', creado_at = 'S1') => ({ ml_order_id, cantidad, precio_unitario, precio_mayorista, estado, creado_at });

Deno.test('total, vendido menos costo y semanas', () => {
  const r = resumirCuenta(
    [v(1, 1, 26469, 15881), v(2, 2, 13214, 7928), v(3, 1, 40625, 24375, 'cancelada'), v(4, 1, 999, 500, 'sombra', 'S0'), v(5, 1, 10000, null)],
    [{ fecha: 'S2', monto: '5000' }], (x) => x, (x) => x,
  );
  const t = r.total;
  igual([t.ordenes, t.unidades, t.vendido, t.costo, t.diferencia, t.sinCosto, t.pagado], [3, 4, 62897, 31737, 21160, 1, 5000]);
  // La semana solo con cancelada/simulada no aparece; la del pago sí.
  igual(r.semanas.map((w) => w.k), ['S2', 'S1']);
});
