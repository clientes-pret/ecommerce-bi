import { assertEquals } from "jsr:@std/assert@1";
import { atributosInvalidos, sinValorViejo } from "./atributos.ts";

const ERR = "Attribute [MATTRESS_SIZE] is not valid, item values [(11609364:2 plazas)]";

Deno.test("lee qué atributo rechazó ML", () => {
  assertEquals(atributosInvalidos([ERR]), ["MATTRESS_SIZE"]);
  assertEquals(atributosInvalidos(["The attributes [GTIN] are required for category [MLA30059]."]), []);
});

Deno.test("saca el id viejo y deja el nombre; no toca los demás", () => {
  const p = { title: "x", attributes: [
    { id: "MATTRESS_SIZE", value_id: "11609364", value_name: "2 plazas" },
    { id: "BRAND", value_id: "1", value_name: "Pret." },
  ] };
  assertEquals(sinValorViejo(p, atributosInvalidos([ERR]))!.attributes, [
    { id: "MATTRESS_SIZE", value_name: "2 plazas" },
    { id: "BRAND", value_id: "1", value_name: "Pret." },
  ]);
});

Deno.test("sin id para sacar no hay reintento", () => {
  assertEquals(sinValorViejo({ attributes: [{ id: "MATTRESS_SIZE", value_name: "2 plazas" }] }, ["MATTRESS_SIZE"]), null);
});
