import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { preparar, resumen } from "../dashboard/proveedores/confirmar-calc.js";

const fila = (sku, extra = {}) => ({ sku, nec_dep: 20, nec_full: 10, pend_u: 0, pend_b: 0, otros: [], lineas: [], respuesta: null, ...extra });
const resp = (extra) => ({ cantidad: null, unidad: "unidades", fecha: null, no_entrega: false, vieja: false, ...extra });

Deno.test("propone lo confirmado sin pasar lo que hace falta", () => {
  assertEquals(preparar(fila("A", { respuesta: resp({ cantidad: 12 }) })).propuesta, 12);
  assertEquals(preparar(fila("A", { respuesta: resp({ cantidad: 500 }) })).propuesta, 30);
  assertEquals(preparar(fila("A", { respuesta: resp({ fecha: "2026-12-20" }) })).propuesta, 30);
  assertEquals(preparar(fila("A", { respuesta: resp({ cantidad: 500 }), otros: [{ proveedor: "Z", pend_u: 25 }] })).propuesta, 5);
  assertEquals(preparar(fila("A", { nec_dep: 0, nec_full: 0, respuesta: resp({ cantidad: 40 }) })).propuesta, 0);
});

Deno.test("sin respuesta o con respuesta vieja no propone nada; 'no tengo' propone cancelar lo pendiente", () => {
  assertEquals(preparar(fila("A")).propuesta, 0);
  assertEquals(preparar(fila("A", { respuesta: resp({ cantidad: 5, vieja: true }) })).propuesta, 0);
  const n = preparar(fila("A", { pend_u: 8, respuesta: resp({ no_entrega: true }) }));
  assertEquals([n.propuesta, n.cancelarInicial], [0, true]);
  assertEquals(preparar(fila("A", { respuesta: resp({ no_entrega: true }) })).cancelarInicial, false);
});

Deno.test("resumen: lo pedido reemplaza, lo marcado se cancela y el resto queda", () => {
  const filas = [
    fila("A", { pend_u: 40, lineas: [{ item: 1 }] }),
    fila("B", { pend_u: 30, lineas: [{ item: 2 }, { item: 3 }] }),
    fila("C", { pend_u: 7, lineas: [{ item: 4 }] }),
    fila("D"),
  ].map(preparar);
  const r = resumen(filas, new Map([["A", "21"], ["B", ""], ["C", "-3"], ["D", "5"]]), new Set(["A", "B"]));
  assertEquals(r.items, [{ sku: "A", cantidad: 21 }, { sku: "D", cantidad: 5 }]);
  assertEquals(r.lineasCanceladas, [2, 3]);          // A se pide de nuevo: no se cancela aunque estuviera tildado
  assertEquals([r.pedirU, r.reemplazaU, r.cancelaU, r.quedaU], [26, 40, 30, 7]);
});
