import { assertEquals } from "jsr:@std/assert@1";
import { armarPaquetes, claseEntrega, type EnVivo, type FilaEntrega, paraJuntar } from "./entregas_logic.ts";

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
