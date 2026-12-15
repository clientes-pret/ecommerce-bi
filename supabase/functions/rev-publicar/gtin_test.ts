import { assert, assertEquals } from "jsr:@std/assert@1";
import { esGtinRepetido, SIN_GTIN, sinGtin } from "./gtin.ts";

Deno.test("reconoce el rechazo por código universal repetido (categoría y marca)", () => {
  assert(esGtinRepetido(["Ingresá un código universal que no hayas usado en la publicación de otra categoría."]));
  assert(esGtinRepetido(["Otra cosa", "Ingresá un código universal que no hayas usado en la publicación de otra marca."]));
  assert(!esGtinRepetido(["El campo GTIN es obligatorio"]));
  assert(!esGtinRepetido([]));
});

Deno.test("sinGtin saca el GTIN y declara que no tiene código", () => {
  const p = { price: 10, attributes: [{ id: "BRAND", value_name: "X" }, { id: "GTIN", value_name: "779123" }] };
  const r = sinGtin(p)!;
  assertEquals(r.price, 10);
  assertEquals(r.attributes, [{ id: "BRAND", value_name: "X" }, { id: "EMPTY_GTIN_REASON", value_name: SIN_GTIN }]);
  assertEquals(p.attributes.length, 2); // no toca el original
});

Deno.test("sinGtin devuelve null si no llevaba GTIN", () => {
  assertEquals(sinGtin({ attributes: [{ id: "BRAND", value_name: "X" }] }), null);
  assertEquals(sinGtin({}), null);
});
