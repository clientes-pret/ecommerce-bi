import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import { agregar, cajasTexto, mover, resumenWhatsApp, sospechosa, totales } from "../dashboard/ingreso/ingreso-calc.js";

Deno.test("cajas y sueltas", () => {
  assertEquals(cajasTexto(43, 10), "4 cajas de 10 + 3 sueltas");
  assertEquals(cajasTexto(10, 10), "1 caja de 10");
  assertEquals(cajasTexto(1, 6), "1 suelta");
  assertEquals(cajasTexto(5, 1), "unidades");
  assertEquals(cajasTexto(1, 1), "unidad");
});

Deno.test("mover nunca baja de cero", () => {
  assertEquals(mover(0, 10, 1), 10);
  assertEquals(mover(5, 10, -1), 0);
  assertEquals(mover(20, 6, -1), 14);
});

Deno.test("agregar junta el mismo SKU, no los nuevos", () => {
  let l = agregar([], { tipo: "existente", sku: "A", cantidad: 10, por_caja: 10 });
  l = agregar(l, { tipo: "existente", sku: "A", cantidad: 3 });
  l = agregar(l, { tipo: "producto_nuevo", nombre: "X", cantidad: 2 });
  l = agregar(l, { tipo: "producto_nuevo", nombre: "X", cantidad: 2 });
  assertEquals(l.length, 3);
  assertEquals(l[0].cantidad, 13);
  assertEquals(totales(l), { productos: 1, unidades: 13, nuevos: 2, unidadesNuevas: 4 });
  assertEquals(sospechosa(300), true);
});

Deno.test("resumen para WhatsApp: cargado, altas y errores separados", () => {
  const t = resumenWhatsApp({
    id: 12, creado_at: "2026-12-17T14:42:00Z", quien: "Mati", proveedor: "Palette", fotos: 2,
    items: [
      { tipo: "existente", sku: "TT500GR-ALCBLANCO", nombre: "JUEGO TOALLA 500GR", variante: "BLANCO", cantidad: 60, estado: "cargado" },
      { tipo: "existente", sku: "X1", nombre: "COMBO", cantidad: 2, estado: "error", detalle: "Es un combo" },
      { tipo: "variante_nueva", nombre: "JUEGO TOALLA 500GR", codigo_madre: "TT500GR-ALC", variante: "Terracota", cantidad: 20, estado: "pendiente_alta" },
      { tipo: "producto_nuevo", nombre: "Mantel antimanchas 180", cantidad: 12, estado: "pendiente_alta" },
    ],
  });
  assertStringIncludes(t, "*Ingreso de mercadería #12* · 17/12");
  assertStringIncludes(t, "11:42");
  assertStringIncludes(t, "Proveedor: Palette");
  assertStringIncludes(t, "*Cargado en Ecomm-App:* 1 producto, 60 u.");
  assertStringIncludes(t, "• JUEGO TOALLA 500GR BLANCO (TT500GR-ALCBLANCO): 60");
  assertStringIncludes(t, "Color/medida nueva de JUEGO TOALLA 500GR (TT500GR-ALC): Terracota — 20 u.");
  assertStringIncludes(t, "Producto nuevo: Mantel antimanchas 180 — 12 u.");
  assertStringIncludes(t, "*No se cargaron, revisar:*\n• COMBO (X1): 2 — Es un combo");
  assertStringIncludes(t, "Remito: 2 fotos");
});
