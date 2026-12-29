import { comparar } from "../dashboard/proveedores/recepcion-calc.js";

function igual(a, b) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} != ${JSON.stringify(b)}`);
}
const dia = (d) => `2026-12-${String(d).padStart(2, "0")}T15:00:00Z`;
let n = 0;
const ing = (id, d) => ({ id, creado_at: dia(d) });
const it = (ingreso_id, clave, cantidad) => ({ id: ++n, ingreso_id, clave, cantidad, nombre: clave });
const lin = (oc, clave, pedida, desde, extra = {}) => ({ id: ++n, oc, clave, pedida, recibida: 0, completa: false, desde: dia(desde), cierra: null, unidad: "unidades", proveedor: "P", ...extra });
const est = (r, i = 0) => r[i].filas.map((f) => [f.clave, f.estado, f.esperado]);

Deno.test("no pedido, de más, de menos, igual y diferencias chicas", () => {
  const r = comparar({
    ingresos: [ing(1, 18)],
    items: [it(1, "A", 4), it(1, "B", 15), it(1, "C", 10), it(1, "D", 6), it(1, "E", 4), it(1, "F", 101)],
    lineas: [lin(9, "B", 12, 11), lin(9, "C", 20, 11), lin(9, "D", 6, 11), lin(9, "E", 5, 11), lin(9, "F", 90, 11), lin(9, "Z", 7, 11)],
  });
  igual(est(r), [["A", "no_pedido", null], ["B", "de_mas", 12], ["C", "de_menos", 20], ["D", "ok", 6], ["E", "dif_chica", 5], ["F", "dif_chica", 90]]);
  igual([r[0].totalAlertas, r[0].faltan.map((f) => [f.clave, f.unidades])], [3, [["Z", 7]]]);
});

Deno.test("se compara con lo pedido ese día: el pedido reemplazado después cuenta y el nuevo no", () => {
  const r = comparar({
    ingresos: [ing(1, 17)], items: [it(1, "A", 12), it(1, "B", 5)],
    lineas: [lin(165, "A", 12, 14, { cierra: dia(23), completa: true }), lin(174, "A", 20, 23), lin(174, "B", 5, 23), lin(88, "B", 5, 1, { cierra: dia(11), completa: true, recibida: 5 })],
  });
  igual(est(r), [["A", "ok", 12], ["B", "no_pedido", null]]);
  igual(r[0].filas[1].despues, [174]);
});

Deno.test("entregas en partes: la segunda completa a la primera y una tercera es de más", () => {
  const lineas = [lin(1, "A", 20, 1)];
  const r = comparar({ ingresos: [ing(1, 5), ing(2, 8), ing(3, 9)], items: [it(1, "A", 10), it(2, "A", 10), it(3, "A", 5)], lineas });
  igual([est(r, 2), est(r, 1), est(r, 0)], [[["A", "completado", 20]], [["A", "ok", 10]], [["A", "de_mas", 0]]]);
});

Deno.test("lo recibido a mano por otro lado se descuenta; si es este mismo ingreso, no", () => {
  const caso = (recibida, entro) => est(comparar({ ingresos: [ing(1, 5)], items: [it(1, "A", entro)], lineas: [lin(1, "A", 20, 1, { recibida })] }))[0];
  igual(caso(10, 10), ["A", "de_menos", 20]);
  igual(caso(15, 5), ["A", "de_menos", 10]);
  igual(caso(20, 5), ["A", "ok", 5].map((x, i) => (i === 2 ? 5 : x)));
});

Deno.test("cerrado a mano después no tapa que llegó de menos", () => {
  const r = comparar({ ingresos: [ing(1, 5)], items: [it(1, "A", 10)], lineas: [lin(1, "A", 20, 1, { recibida: 20, completa: true, cierra: dia(6) })] });
  igual(est(r), [["A", "de_menos", 20]]);
});

Deno.test("suma destinos y renglones repetidos; bultos y sin SKU no se comparan", () => {
  const r = comparar({
    ingresos: [ing(1, 5)], items: [it(1, "A", 10), it(1, "A", 20), it(1, "B", 40), it(1, null, 3), it(1, null, 2)],
    lineas: [lin(1, "A", 18, 1), lin(1, "A", 12, 1), lin(2, "B", 2, 1, { unidad: "bultos" })],
  });
  igual(est(r), [["A", "ok", 30], ["B", "bultos", null], [null, "sin_sku", null], [null, "sin_sku", null]]);
});
