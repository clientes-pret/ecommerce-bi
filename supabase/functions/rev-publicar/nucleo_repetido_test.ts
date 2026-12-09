import { assert, assertFalse } from "jsr:@std/assert@1";
import { repetido, type Resultado } from "./nucleo.ts";

const base: Resultado = { sku: "TT-CANNONGRIS", tipo: "tradicional", tipo_venta: "gold_pro", ok: false, error: "falta TOWEL_TYPE" };

Deno.test("el mismo fallo se reconoce como repetido", () => {
  assert(repetido(base, { ...base }));
});
Deno.test("distinto motivo, tipo de venta o producto no es repetido", () => {
  assertFalse(repetido(base, { ...base, error: "otro" }));
  assertFalse(repetido(base, { ...base, tipo_venta: "gold_special" }));
  assertFalse(repetido(base, { ...base, sku: "TT-CANNONROJO" }));
});
Deno.test("una publicación lograda nunca cuenta como repetida", () => {
  assertFalse(repetido({ ...base, ok: true, ml_item_id: "MLA1" }, { ...base, ok: true, ml_item_id: "MLA1" }));
});

import { falloDefinitivo } from "./nucleo.ts";
Deno.test("solo el rechazo de contenido de ML es definitivo", () => {
  assert(falloDefinitivo({ ...base, error: "Mercado Libre no lo acepta: falta TOWEL_TYPE" }));
  assertFalse(falloDefinitivo({ ...base, error: "No se pudo crear: HTTP 500" }));
  assertFalse(falloDefinitivo({ ...base, ok: true, ml_item_id: "MLA1", error: undefined }));
});
