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

import { conGtin, digitoControl, esGtinRequerido, generarGtin, gtinValido } from "./gtin.ts";

Deno.test("reconoce el rechazo por GTIN obligatorio", () => {
  assert(esGtinRequerido(["The attributes [GTIN] are required for category [MLA30059]. Check the attribute is present"]));
  assert(!esGtinRequerido(["Ingresá un código universal que no hayas usado en la publicación de otra categoría."]));
  assert(!esGtinRequerido([]));
});

Deno.test("dígito de control EAN-13 (códigos reales conocidos)", () => {
  assertEquals(digitoControl("400638133393"), 1); // 4006381333931
  assertEquals(digitoControl("779000000000"), 3);
  assert(gtinValido("4006381333931"));
  assert(!gtinValido("4006381333932"));
  assert(!gtinValido("123"));
});

Deno.test("generarGtin: 13 dígitos, empieza con 779 y control correcto", () => {
  for (let i = 0; i < 200; i++) {
    const g = generarGtin();
    assert(g.startsWith("779") && gtinValido(g), g);
  }
  assertEquals(generarGtin(() => 0), "7790000000003");
});

Deno.test("conGtin reemplaza EMPTY_GTIN_REASON y GTIN viejo", () => {
  const p = { attributes: [{ id: "BRAND", value_name: "X" }, { id: "EMPTY_GTIN_REASON", value_name: SIN_GTIN }, { id: "GTIN", value_name: "1" }] };
  assertEquals(conGtin(p, "7790000000003").attributes, [{ id: "BRAND", value_name: "X" }, { id: "GTIN", value_name: "7790000000003" }]);
});

import { codigoBarrasValido } from "./gtin.ts";
Deno.test("código del revendedor: EAN-13, EAN-8, UPC-12 y GTIN-14 con control", () => {
  assert(codigoBarrasValido("4006381333931"));   // EAN-13
  assert(codigoBarrasValido("96385074"));        // EAN-8
  assert(codigoBarrasValido("036000291452"));    // UPC-A
  assert(codigoBarrasValido("10012345678902"));  // GTIN-14
  assert(!codigoBarrasValido("4006381333932"));
  assert(!codigoBarrasValido("779-123"));
  assert(!codigoBarrasValido(""));
});
