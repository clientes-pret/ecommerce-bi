import { assertEquals } from "jsr:@std/assert@1";
import { armarPaquetes, claseEntrega, type EnVivo, type FilaEntrega, paraJuntar, vivoTN } from "./entregas_logic.ts";

const fila = (o: Partial<FilaEntrega>): FilaEntrega => ({
  revendedor_id: 1, ml_order_id: 10, sku: "A", ml_item_id: "MLA1", cantidad: 1, estado: "sombra", creado_at: "2026-12-01T10:00:00Z",
  entregado_at: null, entregado_por: null, devolver_auto_at: null, recibido_estado: null, recibido_por: null, ...o,
});
const vivo = (envio: EnVivo["envio"], orden: EnVivo["orden"] = { status: "paid" }): EnVivo => ({ orden, envio, envio_leido: true });

Deno.test("qué hay que entregar según el envío de Mercado Libre", () => {
  const f = fila({});
  assertEquals(claseEntrega(f, vivo({ status: "ready_to_ship", substatus: "ready_to_print" })), "pendiente");
  assertEquals(claseEntrega(f, vivo({ status: "pending" })), "pendiente");
  assertEquals(claseEntrega(f, vivo(null)), "pendiente"); // acordar con el comprador
  assertEquals(claseEntrega(f, null), "pendiente"); // sin datos: no se esconde
  assertEquals(claseEntrega(f, vivo({ status: "shipped" })), "salio");
  assertEquals(claseEntrega(f, vivo({ status: "ready_to_ship", substatus: "dropped_off" })), "salio");
  assertEquals(claseEntrega(f, vivo({ status: "ready_to_ship", logistic_type: "fulfillment" })), "full");
  assertEquals(claseEntrega(f, vivo(null, { status: "cancelled" })), "cancelada");
  assertEquals(claseEntrega(fila({ entregado_at: "2026-12-02T10:00:00Z", estado: "cancelada" }), null), "entregado");
});

Deno.test("un carrito es un solo paquete y se suma lo que hay que juntar", () => {
  const carrito = vivo({ status: "ready_to_ship" }, { status: "paid", pack_id: 999 });
  const p = armarPaquetes(
    [fila({ ml_order_id: 10, cantidad: 2 }), fila({ ml_order_id: 11, sku: "B" }), fila({ ml_order_id: 12, creado_at: "2026-11-30T10:00:00Z" })],
    new Map([[10, carrito], [11, carrito], [12, vivo({ status: "shipped" })]]),
  );
  assertEquals(p.map((x) => [x.numero, x.clase, x.ml_order_ids]), [["12", "salio", [12]], ["999", "pendiente", [10, 11]]]);
  assertEquals(paraJuntar(p), [{ sku: "A", cantidad: 2, paquetes: 1 }, { sku: "B", cantidad: 1, paquetes: 1 }]);
});

Deno.test("ventas de Tienda Nube: número #, comprador y si ya salió", () => {
  const abierta = vivoTN({ status: "open", shipping_status: "unpacked", fulfillments: [{ status: "UNPACKED", shipping: { option: { name: "Envío a domicilio" } } }], customer: { name: "Ana" } });
  const salio = vivoTN({ status: "open", shipping_status: "fulfilled", fulfillments: [{ status: "DISPATCHED", tracking_info: { code: "TN123" } }] });
  const cancelada = vivoTN({ status: "cancelled", shipping_status: "unpacked" });
  const f = fila({ canal: "tn", tn_numero: 1042, ml_order_id: 1600000001, ml_item_id: null });
  assertEquals(claseEntrega(f, abierta), "pendiente");
  assertEquals(salio?.envio?.tracking, "TN123");
  assertEquals(vivoTN({ status: "open", shipping_status: "shipped", fulfillments: [{ status: "DELIVERED" }] })?.envio?.status, "delivered");
  assertEquals(claseEntrega(f, salio), "salio");
  assertEquals(claseEntrega(f, cancelada), "cancelada");
  assertEquals(claseEntrega(f, vivoTN(null)), "pendiente"); // sin datos: no se esconde
  const [p] = armarPaquetes([f], new Map([[1600000001, abierta!]]));
  assertEquals([p.canal, p.numero, p.comprador, p.envio?.metodo, p.ml_order_ids], ["tn", "#1042", "Ana", "Envío a domicilio", [1600000001]]);
  // Una venta de ML con el mismo número no se mezcla con una de Tienda Nube.
  const dos = armarPaquetes([fila({ ml_order_id: 1042 }), fila({ canal: "tn", tn_numero: 1042, ml_order_id: 1600000002 })], new Map());
  assertEquals(dos.length, 2);
});

Deno.test("Tienda Nube: entregada se distingue de despachada, y para Entregas las dos ya salieron", () => {
  const entregada = vivoTN({ status: "closed", shipping_status: "delivered" });
  assertEquals(entregada?.envio?.status, "delivered");
  assertEquals(vivoTN({ status: "open", shipping_status: "fulfilled" })?.envio?.status, "shipped");
  assertEquals(claseEntrega(fila({ canal: "tn" }), entregada), "salio");
});
