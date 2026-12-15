import { assert, assertEquals } from "jsr:@std/assert@1";
import { esMarcaPropia, type ItemML, marcaDe, payloadTradicional } from "./logic.ts";

// Caminos de mesa de Pret (14/12/2026): la categoría no tiene BRAND, la marca va en MANUFACTURER ("Fabricante: Pret.").
const CAMINO: ItemML = {
  id: "MLA1", title: "Camino De Mesa Cuadrille Picnic 40x250 Cm Pret Rojo Cuadrillé", category_id: "MLA2",
  attributes: [{ id: "MANUFACTURER", value_name: "Pret." }, { id: "MODEL", value_name: "Picnic" }],
  variations: [{ id: 1, attribute_combinations: [{ id: "COLOR", value_name: "Rojo" }], attributes: [{ id: "SELLER_SKU", value_name: "PAH-CAM-P40X250ROJO" }, { id: "GTIN", value_name: "779" }] }],
};
const attrs = (p: Record<string, unknown>) => p.attributes as { id: string; value_name?: string }[];

Deno.test("sin BRAND la marca sale de MANUFACTURER y cuenta como Pret", () => {
  assertEquals(marcaDe(CAMINO), "Pret.");
  assert(esMarcaPropia(marcaDe(CAMINO), ["Pret.", "Pret A Home"]));
});

Deno.test("BRAND le gana a MANUFACTURER", () => {
  const it = { ...CAMINO, attributes: [{ id: "BRAND", value_name: "Palette" }, { id: "MANUFACTURER", value_name: "Pret." }] };
  assertEquals(marcaDe(it), "Palette");
  assertEquals(marcaDe({ ...CAMINO, attributes: [] }), null);
});

Deno.test("con marca propia se cambia el Fabricante y no se agrega BRAND", () => {
  const p = payloadTradicional(CAMINO, { variacion: CAMINO.variations![0], fotos: ["u"], precio: 100, cantidad: 1, tipoVenta: "gold_pro", marca: "Florinda" });
  const a = attrs(p);
  assertEquals(a.find((x) => x.id === "MANUFACTURER")?.value_name, "Florinda");
  assert(!a.some((x) => x.id === "BRAND"));
  assert(!a.some((x) => x.id === "GTIN"));
  assert(a.some((x) => x.id === "EMPTY_GTIN_REASON"));
});

Deno.test("tal cual (sin marca propia) el Fabricante queda Pret.", () => {
  const p = payloadTradicional(CAMINO, { variacion: CAMINO.variations![0], fotos: ["u"], precio: 100, cantidad: 1, tipoVenta: "gold_pro", marca: null });
  assertEquals(attrs(p).find((x) => x.id === "MANUFACTURER")?.value_name, "Pret.");
});

Deno.test("con marca propia el título tampoco dice Pret", () => {
  const p = payloadTradicional(CAMINO, { variacion: CAMINO.variations![0], fotos: ["u"], precio: 100, cantidad: 1, tipoVenta: "gold_pro", marca: "Florinda" });
  const titulo = String(p.family_name);
  assert(!/pret/i.test(titulo), titulo);
  assert(titulo.includes("Florinda"), titulo);
});

Deno.test("si la de Pret no tiene código de barras se declara que no tiene (ML lo exige en sábanas)", () => {
  const v = { ...CAMINO.variations![0], attributes: [{ id: "SELLER_SKU", value_name: "0056-1IMUNDOSILVESTRE" }] };
  const a = attrs(payloadTradicional({ ...CAMINO, variations: [v] }, { variacion: v, fotos: ["u"], precio: 100, cantidad: 1, tipoVenta: "gold_pro", marca: null }));
  assert(!a.some((x) => x.id === "GTIN"));
  assertEquals(a.find((x) => x.id === "EMPTY_GTIN_REASON")?.value_name, "El producto no tiene código registrado");
});

Deno.test("con código de barras en la de Pret se copia y no se declara que no tiene", () => {
  const a = attrs(payloadTradicional(CAMINO, { variacion: CAMINO.variations![0], fotos: ["u"], precio: 100, cantidad: 1, tipoVenta: "gold_pro", marca: null }));
  assertEquals(a.find((x) => x.id === "GTIN")?.value_name, "779");
  assert(!a.some((x) => x.id === "EMPTY_GTIN_REASON"));
});
