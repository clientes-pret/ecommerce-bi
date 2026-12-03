import { TIPOS_VENTA } from "./logic.ts";
import { assert, assertEquals } from "jsr:@std/assert@1";
import { usuariosPorRevendedor, leerRecargo, medidasPaquete, precioConCuotas, precioPorTipo } from "./logic.ts";
import {
  colorDe, erroresML, esMarcaPropia, type ItemML, leerPedido, limpiarDescripcion, marcaValida, payloadCatalogo,
  payloadTradicional, puedePublicar, reemplazarMarca, skuDe,
} from "./logic.ts";

const DESC = `Sábanas Hoteleras 1200 H King - Pret
Renová tu dormitorio con este juego de sábanas.

Medidas:
- Sábana plana: 260 x 280 cm.


---------------------------------------------------------------------------

SOMOS PRET A HOME

SOMOS UNA MARCA CONFIABLE CON LOCAL COMERCIAL EN CABA.
REALIZAMOS FACTURA A Y B.`;

Deno.test("descripción: corta el bloque de la tienda y los separadores", () => {
  const t = limpiarDescripcion(DESC, null);
  assert(!/somos pret/i.test(t) && !/factura/i.test(t) && !t.includes("----"));
  assert(t.endsWith("- Sábana plana: 260 x 280 cm."));
  assert(t.startsWith("Sábanas Hoteleras 1200 H King - Pret")); // tal cual: la marca del producto queda
});

Deno.test("descripción con marca propia: sin Pret", () => {
  const t = limpiarDescripcion(DESC, "Casa Nube");
  assertEquals(t.split("\n")[0], "Sábanas Hoteleras 1200 H King - Casa Nube");
  assert(!/pret/i.test(t));
});

Deno.test("descripción sin bloque queda igual", () => {
  assertEquals(limpiarDescripcion("Acolchado infantil soft", null), "Acolchado infantil soft");
});

Deno.test("reemplazarMarca cubre las formas de escribir Pret y no toca palabras que la contienen", () => {
  assertEquals(reemplazarMarca("Pret A Home, PRETAHOME, Pret. y pret", "X"), "X, X, X y X");
  assertEquals(reemplazarMarca("interpretación", "X"), "interpretación");
  // el punto de fin de oración se conserva; el de la marca "Pret." en medio de una frase, no
  assertEquals(reemplazarMarca("de la marca Pret. Con unas medidas", "Casa"), "de la marca Casa. Con unas medidas");
  assertEquals(reemplazarMarca("Sábanas Pret. hoteleras", "Casa"), "Sábanas Casa hoteleras");
  assertEquals(reemplazarMarca("Marca: Pret.", "Casa"), "Marca: Casa.");
});

Deno.test("marca propia: solo las marcas de la lista, sin importar mayúsculas", () => {
  assert(esMarcaPropia("Pret.", ["Pret.", "Pret A Home"]));
  assert(esMarcaPropia(" pret a home ", ["Pret.", "Pret A Home"]));
  assert(!esMarcaPropia("Sakura", ["Pret.", "Pret A Home"]));
  assert(!esMarcaPropia(null, ["Pret."]));
});

Deno.test("marca del revendedor: largo razonable y no puede ser Pret", () => {
  assertEquals(marcaValida("  Casa   Nube "), "Casa Nube");
  assertEquals(marcaValida("P"), null);
  assertEquals(marcaValida("Pret Deco"), null);
});

const ITEM: ItemML = {
  id: "MLA1", title: "Juego Cortinas Blackout Pret 2,10x1,40 M", category_id: "MLA4771", currency_id: "ARS",
  attributes: [
    { id: "BRAND", value_name: "Pret.", value_id: "123" }, { id: "MODEL", value_name: "Blackout" },
    { id: "GTIN", value_name: "999" }, { id: "SELLER_PACKAGE_WEIGHT", value_name: "1 kg" }, { id: "VACIO", value_name: null },
    { id: "VALUE_ADDED_TAX", value_name: "21 %", value_id: "48405909" }, { id: "IMPORT_DUTY", value_name: "0 %", value_id: "49553239" },
  ],
  variations: [{
    id: 10, price: 100, attribute_combinations: [{ id: "COLOR", value_name: "Gris claro", value_id: "52" }],
    attributes: [{ id: "SELLER_SKU", value_name: "SKU-GC" }, { id: "GTIN", value_name: "8435561327181" }], picture_ids: ["a", "b"],
  }],
};

Deno.test("tradicional tal cual: marca y GTIN originales, color, SKU, sin atributos de la cuenta de Pret", () => {
  const p = payloadTradicional(ITEM, { variacion: ITEM.variations![0], fotos: ["u1", "u2"], precio: 1234.567, cantidad: 7, tipoVenta: "gold_special", marca: null });
  const a = new Map((p.attributes as { id: string; value_name: string }[]).map((x) => [x.id, x.value_name]));
  assertEquals(a.get("BRAND"), "Pret.");
  assertEquals(a.get("GTIN"), "8435561327181");
  assertEquals(a.get("COLOR"), "Gris claro");
  assertEquals(a.get("SELLER_SKU"), "SKU-GC");
  assert(!a.has("VACIO") && !a.has("EMPTY_GTIN_REASON"));
  assert(a.get("SELLER_PACKAGE_WEIGHT") === "1 kg"); // las medidas del paquete se copian (ML las exige en algunas categorías)
  // IVA e impuesto interno se copian de Pret (ML los exige en varias categorías, ej. MLA30063).
  const at = p.attributes as { id: string; value_name: string; value_id?: string }[];
  assertEquals(at.find((x) => x.id === "VALUE_ADDED_TAX"), { id: "VALUE_ADDED_TAX", value_name: "21 %", value_id: "48405909" });
  assertEquals(at.find((x) => x.id === "IMPORT_DUTY"), { id: "IMPORT_DUTY", value_name: "0 %", value_id: "49553239" });
  assertEquals(p.family_name, "Juego Cortinas Blackout Pret 2,10x1,40 M");
  assertEquals(p.price, 1234.57);
  assertEquals(p.available_quantity, 7);
  assertEquals(p.seller_custom_field, "SKU-GC");
  assertEquals(p.pictures, [{ source: "u1" }, { source: "u2" }]);
});

Deno.test("tradicional con marca propia: BRAND nuevo sin código, sin GTIN, Pret fuera del título", () => {
  const p = payloadTradicional(ITEM, { variacion: ITEM.variations![0], fotos: ["u1"], precio: 100, cantidad: 1, tipoVenta: "gold_pro", marca: "Casa Nube" });
  const at = p.attributes as { id: string; value_name: string; value_id?: string }[];
  const brand = at.find((x) => x.id === "BRAND")!;
  assertEquals(brand, { id: "BRAND", value_name: "Casa Nube" });
  assert(!at.some((x) => x.id === "GTIN"));
  assertEquals(at.find((x) => x.id === "EMPTY_GTIN_REASON")?.value_name, "El producto no tiene código registrado");
  assertEquals(p.family_name, "Juego Cortinas Blackout Casa Nube 2,10x1,40 M");
  assertEquals(p.listing_type_id, "gold_pro");
});

Deno.test("catálogo: ficha de ML + SKU", () => {
  const p = payloadCatalogo({ categoryId: "MLA30059", catalogProductId: "MLA62744056", sku: "X1", precio: 80000, cantidad: 3, tipoVenta: "gold_special" });
  assertEquals(p.catalog_listing, true);
  assertEquals(p.catalog_product_id, "MLA62744056");
  assertEquals(p.attributes, [{ id: "SELLER_SKU", value_name: "X1" }]);
});

Deno.test("sku y color de una variación", () => {
  assertEquals(skuDe([{ id: "SELLER_SKU", value_name: " A1 " }]), "A1");
  assertEquals(skuDe([], "B2"), "B2");
  assertEquals(skuDe([]), null);
  assertEquals(colorDe({ id: 1, attribute_combinations: [{ id: "COLOR", value_name: "Crema" }, { id: "X", value_name: "Liso" }] }), "Crema · Liso");
});

Deno.test("errores de ML: las advertencias no cuentan", () => {
  assertEquals(erroresML(204, null), []);
  assertEquals(erroresML(400, { message: "Validation error", cause: [{ type: "warning", message: "Mandatory free shipping added" }] }), []);
  assertEquals(erroresML(400, { message: "Validation error", cause: [{ type: "error", message: "Falta la marca" }, { type: "warning", message: "x" }] }), ["Falta la marca"]);
  assertEquals(erroresML(403, { message: "forbidden" }), ["forbidden"]);
});

Deno.test("pedido: controla lo que manda el portal", () => {
  const base = { skus: ["A", "A", "B"], tradicional: true, catalogo: false, precio: "1000", tipos_venta: ["gold_special", "hackeo"], pausada: true };
  const r = leerPedido(base);
  assert(r.ok);
  if (r.ok) {
    assertEquals(r.pedido.skus, ["A", "B"]);
    assertEquals(r.pedido.tiposVenta, ["gold_special"]);
    assertEquals(r.pedido.precio, 1000);
    assertEquals(r.pedido.marca, null);
  }
  assert(!leerPedido({ ...base, skus: [] }).ok);
  assert(!leerPedido({ ...base, tradicional: false }).ok);
  assert(!leerPedido({ ...base, tipos_venta: [] }).ok);
  assert(!leerPedido({ ...base, precio: -1 }).ok);
  assert(!leerPedido({ ...base, marca: "Pret" }).ok);
  // 7 colores × 2 tipos de venta = 14 > 12
  assert(!leerPedido({ ...base, skus: ["1", "2", "3", "4", "5", "6", "7"], tipos_venta: ["gold_special", "gold_pro"] }).ok);
});

import { estadoFinal, leerOpcionesMasivas, leerRegla, precioPorRegla } from "./logic.ts";

Deno.test("regla de precio", () => {
  assertEquals(precioPorRegla({ tipo: "pret" }, { pret: 42764.3, costo: 22350 }), 42764);
  assertEquals(precioPorRegla({ tipo: "pret_pct", valor: -5 }, { pret: 10000, costo: 1 }), 9500);
  assertEquals(precioPorRegla({ tipo: "pret_pct", valor: 10 }, { pret: 10000, costo: 1 }), 11000);
  assertEquals(precioPorRegla({ tipo: "costo_pct", valor: 60 }, { pret: null, costo: 22350 }), 35760);
  assertEquals(precioPorRegla({ tipo: "costo_pct", valor: 60 }, { pret: 1, costo: null }), null); // sin costo, no se inventa
  assertEquals(precioPorRegla({ tipo: "pret" }, { pret: null, costo: 5 }), null);
});

Deno.test("regla: valores fuera de rango se rechazan", () => {
  assertEquals(leerRegla({ tipo: "pret_pct", valor: -95 }), null);
  assertEquals(leerRegla({ tipo: "costo_pct", valor: -1 }), null);
  assertEquals(leerRegla({ tipo: "otra" }), null);
  assertEquals(leerRegla({ tipo: "costo_pct", valor: "40" }), { tipo: "costo_pct", valor: 40 });
});

Deno.test("opciones masivas", () => {
  const r = leerOpcionesMasivas({ tradicional: true, tipos_venta: ["gold_pro"], regla: { tipo: "pret" }, todos_colores: true, marca: "Casa Nube" });
  assert(r.ok);
  if (r.ok) { assertEquals(r.op.marca, "Casa Nube"); assertEquals(r.op.todosColores, true); assertEquals(r.op.pausada, false); }
  assert(!leerOpcionesMasivas({ tradicional: true, tipos_venta: ["gold_pro"] }).ok); // sin regla
  assert(!leerOpcionesMasivas({ tipos_venta: ["gold_pro"], regla: { tipo: "pret" } }).ok); // sin tipo
});

Deno.test("estado final de un producto", () => {
  assertEquals(estadoFinal([{ ok: true }, { ok: true }]), "listo");
  assertEquals(estadoFinal([{ ok: true }, { ok: false }]), "parcial");
  assertEquals(estadoFinal([{ ok: false }]), "error");
  assertEquals(estadoFinal([]), "error");
});

import { nombreFamilia } from "./logic.ts";
Deno.test("nombre del producto: sin el color del final y cortado en palabra entera", () => {
  assertEquals(nombreFamilia("Cafetera Prensa Francesa 3 Pocillos Sakura Infusa 350 Ml Blanco", ["Blanco"]),
    "Cafetera Prensa Francesa 3 Pocillos Sakura Infusa 350 Ml");
  assertEquals(nombreFamilia("Sábanas Lisas - Gris Oscuro", ["Gris oscuro"]), "Sábanas Lisas");
  assertEquals(nombreFamilia("Juego Cortinas Blackout Textil Vinilico 2,10x1,40 M 2 Paños", ["Gris claro"]),
    "Juego Cortinas Blackout Textil Vinilico 2,10x1,40 M 2 Paños");
  const largo = nombreFamilia("Juego Sabanas Lisas Hoteleras Piel De Durazno 1200 Hilos King Size Premium Extra", []);
  // "…1200 Hilos King" pasa de 60 letras: se corta antes de "King", en palabra entera
  assertEquals(largo, "Juego Sabanas Lisas Hoteleras Piel De Durazno 1200 Hilos");
});

import { margenDePrecio, precioPorMargen } from "./logic.ts";
Deno.test("precio por ganancia neta: el ejemplo del usuario (costo 60, ML 30 %, ganancia 10 % → 100)", () => {
  assertEquals(precioPorMargen(60, 10, 30), 100);
  assertEquals(precioPorRegla({ tipo: "margen", valor: 10 }, { pret: 1, costo: 22350 }, 30), 37250);
  assertEquals(Math.round(margenDePrecio(100, 60, 30)!), 10);
  assertEquals(precioPorMargen(60, 70, 30), null); // ML + ganancia ≥ 100 %: imposible
  assertEquals(precioPorRegla({ tipo: "margen", valor: 10 }, { pret: 100, costo: null }), null); // sin costo no se inventa
  assertEquals(leerRegla({ tipo: "margen", valor: 10 }), { tipo: "margen", valor: 10 });
  assertEquals(leerRegla({ tipo: "margen", valor: 80 }), null);
  // se redondea hacia arriba: nunca por debajo de la ganancia pedida
  assert(margenDePrecio(precioPorMargen(34500, 10)!, 34500)! >= 10);
});

import { etiquetaDisponible } from "./logic.ts";
Deno.test("etiqueta: solo cuando el envío está listo para despachar", () => {
  assertEquals(etiquetaDisponible({ status: "ready_to_ship", substatus: "ready_to_print" }), true);
  assertEquals(etiquetaDisponible({ status: "ready_to_ship", substatus: "printed" }), true);
  assertEquals(etiquetaDisponible({ status: "ready_to_ship", substatus: "picked_up" }), false);
  assertEquals(etiquetaDisponible({ status: "handling" }), false);
  assertEquals(etiquetaDisponible({ status: "delivered" }), false);
  assertEquals(etiquetaDisponible(null), false);
});

import { periodo } from "./logic.ts";
Deno.test("período de ventas", () => {
  const ahora = new Date("2026-11-19T12:00:00Z"); // 09:00 en Argentina
  assertEquals(periodo(null, null, ahora), { desde: "2026-10-21", hasta: "2026-11-19" }); // últimos 30 días
  assertEquals(periodo("2026-11-01", "2026-11-15", ahora), { desde: "2026-11-01", hasta: "2026-11-15" });
  assertEquals(periodo("2026-11-15", "2026-11-01", ahora), null);          // al revés
  assertEquals(periodo("2024-01-01", "2026-11-01", ahora), null);          // más de un año
  assertEquals(periodo(null, null, new Date("2026-11-20T02:00:00Z"))?.hasta, "2026-11-19"); // 23 h en Argentina: sigue siendo 19
});

import { claveCondicion, condicionDeItem, minutosDePausa } from "./logic.ts";
Deno.test("pausa ante el límite de ML: crece y tiene tope", () => {
  assertEquals([1, 2, 3, 4, 5, 6, 9].map(minutosDePausa), [1, 2, 4, 8, 16, 30, 30]);
});
Deno.test("duplicados: misma condición = mismo tipo y mismas cuotas; las finalizadas no cuentan", () => {
  assertEquals(condicionDeItem({ status: "active", listing_type_id: "gold_special", catalog_listing: false }), claveCondicion("tradicional", "gold_special"));
  assertEquals(condicionDeItem({ status: "paused", listing_type_id: "gold_pro", catalog_listing: true }), "catalogo|gold_pro");
  assertEquals(condicionDeItem({ status: "closed", listing_type_id: "gold_pro" }), null);
  assertEquals(condicionDeItem(null), null);
});

Deno.test("recargo por cuotas: Premium deja la misma ganancia en pesos que Clásica", () => {
  // $100, ML 30 %, costo 60 → en Clásica quedan $10. Premium con 13 % más de comisión: $123 → 123 × (1 − 0,43) − 60 ≈ 10.
  assertEquals(precioConCuotas(100, 13, 30), 123);
  const p = precioConCuotas(39950, 13, 30)!;
  const gananciaClasica = 39950 * 0.70 - 25000, gananciaPremium = p * 0.57 - 25000;
  assertEquals(Math.abs(gananciaPremium - gananciaClasica) < 1, true);
  assertEquals(precioConCuotas(100, 0, 30), 100);
  assertEquals(precioConCuotas(100, 66, 30), null); // no queda margen posible
  assertEquals(precioPorTipo(100, "gold_special", 13, 30), 100);
  assertEquals(precioPorTipo(100, "gold_pro", 13, 30), 123);
  assertEquals(leerRecargo(undefined), 0);
  assertEquals(leerRecargo("13"), 13);
  assertEquals(leerRecargo(-1), null);
  assertEquals(leerRecargo(99), null);
});

Deno.test("medidas del paquete: solo si están las cuatro, y van en la publicación de catálogo", () => {
  const cuatro = [
    { id: "SELLER_PACKAGE_HEIGHT", value_name: "28 cm" }, { id: "SELLER_PACKAGE_WIDTH", value_name: "23 cm" },
    { id: "SELLER_PACKAGE_LENGTH", value_name: "3 cm" }, { id: "SELLER_PACKAGE_WEIGHT", value_name: "240 g" }, { id: "COLOR", value_name: "Gris" },
  ];
  assertEquals(medidasPaquete(cuatro).length, 4);
  assertEquals(medidasPaquete(cuatro.slice(1)), []);
  const p = payloadCatalogo({ categoryId: "MLA1", catalogProductId: "MLA9", sku: "X", precio: 100, cantidad: 1, tipoVenta: "gold_special", medidas: medidasPaquete(cuatro) });
  assertEquals((p.attributes as { id: string }[]).map((a) => a.id).sort(), ["SELLER_PACKAGE_HEIGHT", "SELLER_PACKAGE_LENGTH", "SELLER_PACKAGE_WEIGHT", "SELLER_PACKAGE_WIDTH", "SELLER_SKU"]);
});

// ---- Medidas del paquete cargadas por el revendedor (25/11/2026) ----
import { atributosMedidas, conMedidas, faltanMedidas, leerMedidas } from "./logic.ts";

Deno.test("leerMedidas: acepta coma decimal, redondea y controla rangos", () => {
  const r = leerMedidas({ alto: "48", ancho: "36,25", largo: 8, peso: "1290.4" });
  assertEquals(r, { ok: true, m: { alto: 48, ancho: 36.3, largo: 8, peso: 1290 } });
  assertEquals(leerMedidas({ alto: 0, ancho: 1, largo: 1, peso: 1 }).ok, false);
  assertEquals(leerMedidas({ alto: 1, ancho: 301, largo: 1, peso: 1 }).ok, false);
  assertEquals(leerMedidas({ alto: 1, ancho: 1, largo: 1, peso: "" }).ok, false);
  assertEquals(leerMedidas({ alto: "a", ancho: 1, largo: 1, peso: 1 }).ok, false);
});

Deno.test("conMedidas: agrega las cuatro si faltan; si la publicación ya las trae, no las toca", () => {
  const m = atributosMedidas({ alto: 48, ancho: 36, largo: 8, peso: 1290 });
  assertEquals(m.map((a) => a.value_name), ["48 cm", "36 cm", "8 cm", "1290 g"]);
  const sin = { attributes: [{ id: "BRAND", value_name: "Pret." }, { id: "SELLER_PACKAGE_HEIGHT", value_name: "5 cm" }] };
  assertEquals((conMedidas(sin, m).attributes as { id: string }[]).map((a) => a.id),
    ["BRAND", "SELLER_PACKAGE_HEIGHT", "SELLER_PACKAGE_WIDTH", "SELLER_PACKAGE_LENGTH", "SELLER_PACKAGE_WEIGHT"]);
  const con = { attributes: atributosMedidas({ alto: 1, ancho: 2, largo: 3, peso: 4 }) };
  assertEquals(conMedidas(con, m), con);
  assertEquals(conMedidas(sin, []), sin);
});

Deno.test("faltanMedidas: reconoce el error de ML", () => {
  assertEquals(faltanMedidas(["The attributes [seller_package_height, seller_package_width, seller_package_length, seller_package_weight] are all required"]), true);
  assertEquals(faltanMedidas(["Otro error"]), false);
});

Deno.test("condiciones de venta: sin retiro en persona y siempre con garantía del vendedor", () => {
  const gar = (plazo: string) => [{ id: "WARRANTY_TYPE", value_name: "Garantía del vendedor" }, { id: "WARRANTY_TIME", value_name: plazo }];
  const o = { variacion: ITEM.variations![0], fotos: ["u1"], precio: 100, cantidad: 1, tipoVenta: "gold_special" as const, marca: null };
  const cat = { categoryId: "MLA30059", catalogProductId: "MLA1", sku: "X1", precio: 1, cantidad: 1, tipoVenta: "gold_pro" as const };
  // Sin dato en la publicación de Pret: 5 días.
  for (const p of [payloadTradicional(ITEM, o), payloadCatalogo(cat)]) {
    assertEquals((p.shipping as { local_pick_up: boolean }).local_pick_up, false);
    assertEquals(p.sale_terms, gar("5 días"));
  }
  // El plazo se toma de Pret; el tipo es siempre del vendedor, aunque Pret diga otra cosa.
  const pret = [{ id: "WARRANTY_TYPE", value_name: "Sin garantía" }, { id: "WARRANTY_TIME", value_name: "1 meses" }, { id: "INVOICE", value_name: "Factura A" }];
  assertEquals(payloadTradicional({ ...ITEM, sale_terms: pret }, o).sale_terms, gar("1 meses"));
  assertEquals(payloadCatalogo({ ...cat, condicionesPret: pret }).sale_terms, gar("1 meses"));
});

Deno.test("quién puede publicar: activos y cuentas de solo publicar pausadas (de a una y en masiva)", () => {
  assert(puedePublicar("activo", false));
  assert(puedePublicar("pausado", true)); // LAVANCASA
  assert(!puedePublicar("pausado", false) && !puedePublicar("pausado", null));
  for (const e of ["inactivo", "desconectado", "congelado"]) assert(!puedePublicar(e, true));
});

Deno.test("usuarios por revendedor: cada uno con su último ingreso, ordenados; los del equipo no entran", () => {
  const r = usuariosPorRevendedor(
    [
      { id: "z", email: "zoe@usuarios.revendedores.pretahome.com.ar", last_sign_in_at: "2026-11-30T10:00:00Z" },
      { id: "a", email: "ana@ejemplo.com" },
      { id: "e", email: "equipo@ejemplo.com" },
    ],
    [{ user_id: "z", revendedor_id: 4 }, { user_id: "a", revendedor_id: 4 }],
  );
  assertEquals(r, { 4: [{ usuario: "ana@ejemplo.com", ultimo_ingreso: null }, { usuario: "zoe", ultimo_ingreso: "2026-11-30T10:00:00Z" }] });
});

Deno.test("pedido con precio por tipo (calculado con los cargos reales) y bajar de $33.000 en la masiva", () => {
  const base = { skus: ["A"], tradicional: true, catalogo: false, precio: 1000, tipos_venta: ["gold_special", "gold_pro"] };
  const r = leerPedido({ ...base, precios: { gold_special: 1000.4, gold_pro: 1300, otro: 5 } });
  assert(r.ok);
  if (r.ok) assertEquals(r.pedido.preciosTipo, { gold_special: 1000, gold_pro: 1300 });
  assert(!leerPedido({ ...base, precios: { gold_special: 1000 } }).ok);
  const sin = leerPedido(base);
  assert(sin.ok && !("preciosTipo" in sin.pedido));
  const m = leerOpcionesMasivas({ tradicional: true, tipos_venta: ["gold_special"], regla: { tipo: "pret" }, bajar_33: true });
  assert(m.ok && m.op.bajar33 === true);
});

Deno.test("pedido de publicación con precio por color (2/12/2026)", () => {
  const base = { skus: ["A", "B"], tradicional: true, tipos_venta: ["gold_special"], precio: 76261 };
  const ok = leerPedido({ ...base, precios_sku: { A: { gold_special: 49979 }, B: { gold_special: 76261.4 }, X: { gold_special: 1 } } });
  assert(ok.ok);
  assertEquals(ok.pedido.preciosSku, { A: { gold_special: 49979 }, B: { gold_special: 76261 } });
  const mal = leerPedido({ ...base, precios_sku: { A: { gold_special: 49979 } } });
  assertEquals(mal, { ok: false, error: "Falta el precio de B en " + TIPOS_VENTA.gold_special + "." });
  const sin = leerPedido(base);
  assert(sin.ok && sin.pedido.preciosSku === undefined);
});

// ── Título y modelo propios al publicar con marca propia (3/12/2026) ──
const itPropio: ItemML = {
  id: "MLA9", title: "Cortina Black Out Pret 140x220 Cm Blanco", category_id: "MLA1", sale_terms: [],
  attributes: [{ id: "BRAND", value_name: "Pret." }, { id: "MODEL", value_name: "Black Out", value_id: "123" }],
  variations: [
    { id: 1, attribute_combinations: [{ id: "COLOR", value_name: "Blanco" }] },
    { id: 2, attribute_combinations: [{ id: "COLOR", value_name: "Gris Claro" }] },
  ],
};
const armarPropio = (n: number, extra: Record<string, unknown>) =>
  payloadTradicional(itPropio, { variacion: itPropio.variations![n], fotos: ["x"], precio: 100, cantidad: 1, tipoVenta: "gold_special", marca: "Casa Nube", ...extra }) as { family_name: string; attributes: { id: string; value_name?: string; value_id?: string }[]; title?: string };
const modeloDe = (p: ReturnType<typeof armarPropio>) => p.attributes.filter((a) => a.id === "MODEL");

Deno.test("sin título ni modelo propios, la publicación queda como siempre", () => {
  const p = armarPropio(0, { titulo: null, modelo: null });
  assertEquals(p, armarPropio(0, {}));
  assertEquals(p.family_name, "Cortina Black Out Casa Nube 140x220 Cm");
  assertEquals(modeloDe(p), [{ id: "MODEL", value_name: "Black Out", value_id: "123" }]);
});

Deno.test("título y modelo propios van como family_name y MODEL (sin el código del modelo viejo)", () => {
  const p = armarPropio(0, { titulo: "Cortina Opaca Living 140x220", modelo: "Nórdica" });
  assertEquals(p.family_name, "Cortina Opaca Living 140x220");
  assertEquals(modeloDe(p), [{ id: "MODEL", value_name: "Nórdica" }]);
  assertEquals(p.title, undefined); // ML no deja mandar el título: lo arma desde family_name
});

Deno.test("si la publicación de Pret no tiene modelo, se agrega el propio", () => {
  const it = { ...itPropio, attributes: [{ id: "BRAND", value_name: "Pret." }] };
  const p = payloadTradicional(it, { variacion: it.variations![0], fotos: ["x"], precio: 1, cantidad: 1, tipoVenta: "gold_pro", marca: "Casa Nube", modelo: "Nórdica" }) as ReturnType<typeof armarPropio>;
  assertEquals(modeloDe(p), [{ id: "MODEL", value_name: "Nórdica" }]);
});

Deno.test("un título propio que termina en un color queda igual para todos los colores", () => {
  const titulo = "Cortina Opaca Living Gris Claro";
  assertEquals(armarPropio(0, { titulo }).family_name, "Cortina Opaca Living");
  assertEquals(armarPropio(1, { titulo }).family_name, "Cortina Opaca Living");
});

Deno.test("con la marca original no se cambia ni el título ni el modelo", () => {
  const p = armarPropio(0, { marca: null, titulo: "Otro Título", modelo: "Otro" });
  assertEquals(p.family_name, "Cortina Black Out Pret 140x220 Cm");
  assertEquals(modeloDe(p)[0].value_name, "Black Out");
});

Deno.test("el pedido del portal: título y modelo opcionales, controlados y solo con marca propia en tradicional", () => {
  const base = { skus: ["A"], tradicional: true, tipos_venta: ["gold_special"], precio: 100, marca: "Casa Nube" };
  const leer = (x: Record<string, unknown>) => leerPedido({ ...base, ...x });
  const ok = leer({ titulo: "  Cortina   Opaca ", modelo: " Nórdica " });
  assert(ok.ok);
  assertEquals([ok.pedido.titulo, ok.pedido.modelo], ["Cortina Opaca", "Nórdica"]);
  const vacio = leer({ titulo: "  ", modelo: null });
  assert(vacio.ok && !("titulo" in vacio.pedido) && !("modelo" in vacio.pedido));
  for (const x of [{ titulo: "a".repeat(61) }, { modelo: "x" }, { titulo: "Cortina Pret Blanca" }, { modelo: "PretaHome" }]) assert(!leer(x).ok, JSON.stringify(x));
  assert(leer({ titulo: "Cortina para interpretar" }).ok);
  for (const x of [{ marca: null }, { tradicional: false, catalogo: true }]) {
    const r = leer({ ...x, titulo: "Cortina Opaca", modelo: "Nórdica" });
    assert(r.ok && !("titulo" in r.pedido) && !("modelo" in r.pedido));
  }
});
