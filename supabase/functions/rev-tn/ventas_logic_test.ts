import { assertEquals } from "jsr:@std/assert@1";
import { despachadaTN, esAvisoDeVenta, estadoOrdenTN, lineasVentaTN } from "./ventas_logic.ts";

Deno.test("estadoOrdenTN: paga = venta, sin pagar = nada, cancelada / reembolsada / anulada = cancelada", () => {
  assertEquals(estadoOrdenTN({ id: 1, status: "open", payment_status: "paid" }), "sombra");
  assertEquals(estadoOrdenTN({ id: 1, status: "closed", payment_status: "paid" }), "sombra");
  assertEquals(estadoOrdenTN({ id: 1, status: "open", payment_status: "partially_refunded" }), "sombra");
  assertEquals(estadoOrdenTN({ id: 1, status: "open", payment_status: "pending" }), null);
  assertEquals(estadoOrdenTN({ id: 1, status: "open", payment_status: "authorized" }), null);
  assertEquals(estadoOrdenTN({ id: 1, status: "cancelled", payment_status: "paid" }), "cancelada");
  assertEquals(estadoOrdenTN({ id: 1, status: "open", payment_status: "refunded" }), "cancelada");
  assertEquals(estadoOrdenTN({ id: 1, status: "open", payment_status: "voided" }), "cancelada");
  assertEquals(estadoOrdenTN({ id: 1, status: "cancelled", payment_status: "pending" }), "cancelada");
});

Deno.test("despachadaTN: enviada sí, por empaquetar / por enviar no, desconocido null", () => {
  assertEquals(despachadaTN({ id: 1, shipping_status: "fulfilled" }), true);
  assertEquals(despachadaTN({ id: 1, shipping_status: "shipped" }), true);
  assertEquals(despachadaTN({ id: 1, shipping_status: "unpacked" }), false);
  assertEquals(despachadaTN({ id: 1, shipping_status: "unfulfilled" }), false);
  assertEquals(despachadaTN({ id: 1, shipping_status: null }), null);
  assertEquals(despachadaTN({ id: 1, shipping_status: "otro" }), null);
});

Deno.test("lineasVentaTN: solo las variantes vinculadas, mismo SKU sumado, precio promedio por unidad", () => {
  const vinc = new Map([[10, "PH-A"], [11, "PH-B"]]);
  const o = {
    id: 1,
    products: [
      { variant_id: 10, quantity: 1, price: "1000.00" },
      { variant_id: 99, quantity: 3, price: "500" }, // producto propio del revendedor: no cuenta
      { variant_id: "11", quantity: "2", price: 2000 },
      { variant_id: 10, quantity: 1, price: "1200.00" },
      { variant_id: 11, quantity: 0, price: 2000 },
    ],
  };
  assertEquals(lineasVentaTN(o, vinc), [
    { sku: "PH-A", cantidad: 2, precio_unitario: 1100 },
    { sku: "PH-B", cantidad: 2, precio_unitario: 2000 },
  ]);
  assertEquals(lineasVentaTN({ id: 2, products: [{ variant_id: 10, quantity: 1, price: null }] }, vinc), [{ sku: "PH-A", cantidad: 1, precio_unitario: null }]);
  assertEquals(lineasVentaTN({ id: 3 }, vinc), []);
});

Deno.test("esAvisoDeVenta", () => {
  assertEquals(["order/paid", "order/cancelled", "order/updated", "order/created", "product/updated"].map(esAvisoDeVenta), [true, true, true, false, false]);
});
