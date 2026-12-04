import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { compromisos } from "../dashboard/proveedores/compromisos.js";

const HOY = "2026-12-10";
const fila = (sku, respuesta, extra = {}) => ({ proveedor: "P", sku, pend_u: 10, pend_b: 0, respuesta, ...extra });
const resp = (extra) => ({ cantidad: 10, unidad: "unidades", fecha: null, no_entrega: false, vieja: false, creado_at: "2026-12-01T15:00:00Z", ...extra });

Deno.test("separa con fecha, sin fecha y no tiene; ignora viejas y sin respuesta", () => {
  const r = compromisos([
    fila("A", resp({ fecha: "2026-12-05" })),
    fila("B", resp({ fecha: "2026-12-17" })),
    fila("C", resp({ fecha: "2026-12-18" })),
    fila("D", resp({})),
    fila("E", resp({ no_entrega: true, cantidad: null })),
    fila("F", resp({ fecha: "2026-12-12", vieja: true })),
    fila("G", null),
  ], [], HOY);
  assertEquals(r.fechas.map((f) => [f.sku, f.estado]), [["A", "vencida"], ["B", "semana"], ["C", "despues"]]);
  assertEquals(r.sinfecha.map((f) => f.sku), ["D"]);
  assertEquals(r.notiene.map((f) => f.sku), ["E"]);
});

Deno.test("una fecha pasada no está vencida si entró lo comprometido después de la respuesta", () => {
  const saldo = [fila("A", resp({ fecha: "2026-12-05" }))];
  const lote = (fecha, unidades, estado = "detectado") => ({ sku: "A", fecha, unidades, estado });
  assertEquals(compromisos(saldo, [lote("2026-12-04", 10)], HOY).fechas[0].estado, "llegada");
  assertEquals(compromisos(saldo, [lote("2026-12-04", 6)], HOY).fechas[0].estado, "vencida");
  assertEquals(compromisos(saldo, [lote("2026-12-01", 10)], HOY).fechas[0].estado, "vencida");      // el mismo día no cuenta
  assertEquals(compromisos(saldo, [lote("2026-12-04", 10, "descartado")], HOY).fechas[0].estado, "vencida");
});

Deno.test("en bultos nunca se da por llegado: no se sabe cuántas unidades trae", () => {
  const r = compromisos([fila("A", resp({ fecha: "2026-12-05", unidad: "bultos", cantidad: 2 }), { pend_u: 0, pend_b: 2 })],
    [{ sku: "A", fecha: "2026-12-04", unidades: 500, estado: "detectado" }], HOY);
  assertEquals(r.fechas[0].estado, "vencida");
});
