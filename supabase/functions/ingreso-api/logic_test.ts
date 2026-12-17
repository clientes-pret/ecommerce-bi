import { assertEquals } from "jsr:@std/assert@1";
import { armarResultados, candidatosAlta, claveItem, estadoIngreso, estadoTrasMovimiento, etiquetaVariante, motivoIngreso, normalizar } from "./logic.ts";

Deno.test("etiqueta: sufijo del SKU, si no 'Color X' de la descripción", () => {
  assertEquals(etiquetaVariante("TT500GR-ALC", "TT500GR-ALCBLANCO", "Juego Toalla - Toallón Hotelero"), "BLANCO");
  assertEquals(etiquetaVariante("STRIPE-3", "STRIPE-3-ECRU", "x"), "ECRU");
  assertEquals(etiquetaVariante("TT-DANSQUARES500", "OTRO-SKU", "Color Magenta"), "Magenta");
  assertEquals(etiquetaVariante("A", "A", "Una descripción larguísima que es el título de la publicación de ML"), "");
});

Deno.test("normalizar quita acentos y signos", () => {
  assertEquals(normalizar("Sábana  600-Hilos/Queen"), "sabana 600 hilos queen");
});

const toallas = [
  { code: "TT500GR-ALCX2", description: "TOALLA ALCOYANA 500 SET X2", variants: [
    { id: 1, sku: "TT500GR-ALCX2BLANCO", is_combo: true, total_stock: 0, warehouses: [{ id: 1083, stock: 0 }] },
  ] },
  { code: "TT500GR-ALC", description: "JUEGO TOALLA TOALLON 500GR ALCOYANA", variants: [
    { id: 2, sku: "TT500GR-ALCARENA", total_stock: 3, warehouses: [{ id: 1083, stock: 3 }], image_url: "a.jpg" },
    { id: 3, sku: "TT500GR-ALCBLANCO", total_stock: 9, warehouses: [{ id: 1083, stock: 7 }] },
  ] },
];

Deno.test("resultados: primero la variante que tiene todas las palabras; stock del depósito", () => {
  const r = armarResultados(toallas, "toalla 500 blanco", 1083);
  assertEquals(r.map((p) => p.codigo), ["TT500GR-ALC", "TT500GR-ALCX2"]); // el que es solo combos va al final
  const juego = r.find((p) => p.codigo === "TT500GR-ALC")!;
  assertEquals(juego.variantes.map((v) => v.variante), ["BLANCO", "ARENA"]);
  assertEquals(juego.variantes[0].stock, 7);
  assertEquals(juego.imagen, "a.jpg");
  assertEquals(r[1].variantes[0].combo, true);
});

Deno.test("clave y motivo", () => {
  assertEquals(claveItem(12, 345), "ingreso-12-345");
  assertEquals(claveItem(12, 345, true), "ingreso-alta-12-345");
  assertEquals(motivoIngreso(7, "Mati", " Palette "), "Ingreso de mercadería #7 · Mati · Palette");
  assertEquals(motivoIngreso(7, "Mati", null), "Ingreso de mercadería #7 · Mati");
});

Deno.test("estado tras el movimiento", () => {
  assertEquals(estadoTrasMovimiento({ resultado: "aplicada", stockDespues: 10 }, null).estado, "cargado");
  assertEquals(estadoTrasMovimiento({ resultado: "reintentar_misma_clave", esperarSegundos: 2 }, null).estado, "a_cargar");
  assertEquals(estadoTrasMovimiento({ resultado: "rechazada", motivo: "x" }, null).estado, "error");
  assertEquals(estadoTrasMovimiento({ resultado: "desconocido" }, "COMBO_STOCK_NOT_EDITABLE").estado, "error");
  // Resultado desconocido sin código: NO se reintenta con otra clave, queda a revisar.
  assertEquals(estadoTrasMovimiento({ resultado: "desconocido" }, null).estado, "a_revisar");
});

Deno.test("estado del ingreso", () => {
  assertEquals(estadoIngreso(["cargado", "a_cargar"]), "cargando");
  assertEquals(estadoIngreso(["cargado", "cargado"]), "cargado");
  assertEquals(estadoIngreso(["cargado", "a_revisar"]), "con_errores");
  assertEquals(estadoIngreso([]), "cargado"); // solo productos nuevos: no había nada para cargar
});

Deno.test("candidatos: variante nueva solo entre las variantes que no existían, probable si coincide el color", () => {
  const prods = armarResultados([{ code: "TT500GR-ALC", description: "JUEGO TOALLA 500GR", variants: [
    { id: 2, sku: "TT500GR-ALCARENA" }, { id: 3, sku: "TT500GR-ALCBLANCO" }, { id: 4, sku: "TT500GR-ALCTERRACOTA" }, { id: 5, sku: "TT500GR-ALCVERDE" },
  ] }, { code: "OTRO", description: "OTRO", variants: [{ id: 9, sku: "OTROTERRACOTA" }] }], "TT500GR-ALC", 1083);
  const c = candidatosAlta({ tipo: "variante_nueva", nombre: "Toalla", variante: "Terracota", codigo_madre: "TT500GR-ALC", skus_conocidos: ["TT500GR-ALCARENA", "TT500GR-ALCBLANCO"] }, prods);
  assertEquals(c.map((x) => [x.sku, x.probable]), [["TT500GR-ALCTERRACOTA", true], ["TT500GR-ALCVERDE", false]]);
});

Deno.test("candidatos: producto nuevo con SKU de etiqueta, y nunca combos", () => {
  const prods = armarResultados([{ code: "MAN", description: "MANTEL ANTIMANCHAS 180", variants: [
    { id: 1, sku: "MAN180BEIGE" }, { id: 2, sku: "MAN180GRIS" }, { id: 3, sku: "MAN180X2", is_combo: true },
  ] }], "mantel", 1083);
  const c = candidatosAlta({ tipo: "producto_nuevo", nombre: "Mantel antimanchas", sku: "man180beige" }, prods);
  assertEquals(c[0].sku, "MAN180BEIGE");
  assertEquals(c[0].probable, true);
  assertEquals(c.some((x) => x.sku === "MAN180X2"), false);
  const d = candidatosAlta({ tipo: "producto_nuevo", nombre: "Mantel antimanchas" }, prods);
  assertEquals(d.every((x) => x.probable), true);
});
