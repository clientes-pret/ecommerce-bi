import { assert, assertEquals } from "jsr:@std/assert@1";
import { cambiosDeMarca, confirmadas, crearState, datosTienda, firmaValida, invitacionDelState, aplicarPrecios, coincidencias, marcaTienda, fotosDeVariantes, llamadasDeStock, productoParaPublicar, STATE_VIDA_MS, variantesQueYaNoEstan } from "./logic.ts";

Deno.test("firma: válida solo con el mismo cuerpo y secreto", async () => {
  const cuerpo = '{"store_id":123,"event":"product/updated","id":9}';
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("s3cr3t"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const firma = Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(cuerpo)))).map((b) => b.toString(16).padStart(2, "0")).join("");
  assert(await firmaValida(cuerpo, firma, "s3cr3t"));
  assert(await firmaValida(cuerpo, firma.toUpperCase(), "s3cr3t"));
  assert(!await firmaValida(cuerpo + " ", firma, "s3cr3t"));
  assert(!await firmaValida(cuerpo, firma, "otro"));
  assert(!await firmaValida(cuerpo, null, "s3cr3t"));
  assert(!await firmaValida(cuerpo, firma, ""));
});

Deno.test("state: firmado, con invitación y vencimiento", async () => {
  const st = await crearState(42, "x", 1_000_000);
  assertEquals(await invitacionDelState(st, "x", 1_000_000 + 1000), 42);
  assertEquals(await invitacionDelState(st, "y", 1_000_000 + 1000), null);
  assertEquals(await invitacionDelState(st, "x", 1_000_000 + STATE_VIDA_MS + 1), null);
  assertEquals(await invitacionDelState(st.replace(".42.", ".43."), "x", 1_000_000 + 1000), null);
});

Deno.test("vínculos: se sueltan solo las variantes que ya no existen; nunca se agrega nada por SKU", () => {
  const existentes = [
    { variant_id: 10, sku: "PAH-A", vinculo: "creada" as const },
    { variant_id: 11, sku: "PAH-B", vinculo: "manual" as const },
    { variant_id: 12, sku: "PAH-C", vinculo: "creada" as const },
  ];
  // La 10 cambió de SKU (sigue siendo lo publicado), la 12 se borró, apareció una 13 nueva con SKU del catálogo.
  assertEquals(variantesQueYaNoEstan({ id: 1, variants: [{ id: 10, sku: "OTRO" }, { id: 11, sku: "PAH-B" }, { id: 13, sku: "PAH-A" }] }, existentes), [12]);
  assertEquals(variantesQueYaNoEstan({ id: 1, variants: [] }, existentes), [10, 11, 12]);
  assertEquals(variantesQueYaNoEstan({ id: 1, variants: [{ id: 10 }] }, []), []);
});

Deno.test("stock: hasta 50 variantes por llamada, agrupadas por producto, solo stock", () => {
  const pend = Array.from({ length: 120 }, (_, i) => ({ store_id: 1, product_id: Math.floor(i / 3), variant_id: i, nueva: i % 7 }));
  const ll = llamadasDeStock(pend);
  assertEquals(ll.length, 3);
  assertEquals(ll.map((l) => l.variantes.length), [50, 50, 20]);
  for (const l of ll) {
    assertEquals(l.cuerpo.reduce((s, p) => s + p.variants.length, 0), l.variantes.length);
    for (const p of l.cuerpo) for (const v of p.variants) assertEquals(Object.keys(v).sort(), ["id", "inventory_levels"]);
  }
  assertEquals(ll[0].cuerpo[0], { id: 0, variants: [{ id: 0, inventory_levels: [{ stock: 0 }] }, { id: 1, inventory_levels: [{ stock: 1 }] }, { id: 2, inventory_levels: [{ stock: 2 }] }] });
});

Deno.test("stock: con depósito elegido lo manda a ese; nunca negativo", () => {
  const [l] = llamadasDeStock([{ store_id: 1, product_id: 5, variant_id: 9, nueva: -3 }], "LOC1");
  assertEquals(l.cuerpo, [{ id: 5, variants: [{ id: 9, inventory_levels: [{ stock: 0, location_id: "LOC1" }] }] }]);
});

Deno.test("confirmadas: solo success true", () => {
  const env = [{ store_id: 1, product_id: 5, variant_id: 9, nueva: 1 }, { store_id: 1, product_id: 5, variant_id: 10, nueva: 2 }];
  assertEquals(confirmadas([{ id: 5, variants: [{ id: 9, success: true }, { id: 10, success: false }] }], env).map((v) => v.variant_id), [9]);
  assertEquals(confirmadas({ error: "x" }, env), []);
  assertEquals(confirmadas(null, env), []);
});

Deno.test("datosTienda: nombre por idioma y dominio", () => {
  assertEquals(datosTienda({ name: { es: "Majane" }, domains: ["majane.com.ar"], original_domain: "majane.mitiendanube.com" }), { nombre: "Majane", url: "https://majane.com.ar" });
  assertEquals(datosTienda({ name: { pt: "Loja" }, original_domain: "loja.nuvemshop.com.br" }), { nombre: "Loja", url: "https://loja.nuvemshop.com.br" });
  assertEquals(datosTienda(null), { nombre: null, url: null });
});

Deno.test("coincidencias: solo SKUs del catálogo, sin las ya vinculadas, con nombre y variante", () => {
  const prods = [
    { id: 1, name: { es: "Sábana 600 hilos" }, variants: [
      { id: 10, sku: " pah-a ", values: [{ es: "Queen" }, { es: "Blanco" }] },
      { id: 11, sku: "PAH-B", values: [] },
      { id: 12, sku: "OTRO" },
      { id: 13, sku: "" },
    ] },
  ];
  assertEquals(coincidencias(prods, new Set(["pah-a", "pah-b"]), new Set([11])), [
    { product_id: 1, variant_id: 10, sku: "pah-a", producto: "Sábana 600 hilos", variante: "Queen / Blanco" },
  ]);
});

Deno.test("publicar: producto con variantes, precio sugerido, costo mayorista y fotos sin repetir", () => {
  const base = { nombre: "Sábana 600 hilos", descripcion_html: "<p>Algodón</p>", descripcion: "Algodón", atributos: ["Medida", "Color"],
    peso: 1.2, alto: 10, ancho: 30, profundidad: 40, precio_sugerido: 50000, mayorista: 20000 };
  const p = productoParaPublicar([
    { ...base, sku: "A", titulo: "Sábana - Queen - Blanco", valores: ["Queen", "Blanco"], fotos: ["f1", "f2"], stock: 5.7 },
    { ...base, sku: "B", titulo: "Sábana - King - Blanco", valores: ["King", "Blanco"], fotos: ["f2", "f3"], stock: -2, peso: null },
  ]) as { name: unknown; attributes: unknown; images: unknown; variants: Record<string, unknown>[] };
  assertEquals(p.name, { es: "Sábana 600 hilos" });
  assertEquals(p.attributes, [{ es: "Medida" }, { es: "Color" }]);
  assertEquals(p.images, [{ src: "f1" }, { src: "f2" }, { src: "f3" }]);
  assertEquals(p.variants[0].stock, 5);
  assertEquals(p.variants[1].stock, 0);
  assertEquals(p.variants[0].price, "50000");
  assertEquals(p.variants[0].cost, "20000");
  assertEquals(p.variants[1].weight, undefined);
  assertEquals(p.variants[1].values, [{ es: "King" }, { es: "Blanco" }]);
});

Deno.test("publicar: valores que no coinciden con los atributos → atributo Variante", () => {
  const f = { nombre: "X", descripcion_html: null, descripcion: "a\nb", atributos: ["Color"], fotos: [], precio_sugerido: null, mayorista: null,
    stock: 1, peso: null, alto: null, ancho: null, profundidad: null };
  const p = productoParaPublicar([{ ...f, sku: "A", titulo: "X rojo", valores: ["Rojo"] }, { ...f, sku: "B", titulo: "X azul", valores: [] }]) as
    { attributes: unknown; description: unknown; variants: Record<string, unknown>[] };
  assertEquals(p.attributes, [{ es: "Variante" }]);
  assertEquals(p.variants[1].values, [{ es: "X azul" }]);
  assertEquals(p.description, { es: "a<br>b" });
  const uno = productoParaPublicar([{ ...f, sku: "A", titulo: "X", valores: null, atributos: null }]) as { attributes: unknown; variants: Record<string, unknown>[] };
  assertEquals(uno.attributes, []);
  assertEquals(uno.variants[0].values, []);
});

Deno.test("fotos por variante: cada color con su foto; si todas comparten la misma, nada", () => {
  const f = (sku: string, fotos: string[]) => ({ sku, nombre: "X", titulo: sku, atributos: ["Color"], valores: [sku], descripcion_html: null, descripcion: null,
    fotos, precio_sugerido: null, mayorista: null, stock: 1, peso: null, alto: null, ancho: null, profundidad: null });
  const filas = [f("A", ["fa", "comun"]), f("B", ["fb", "comun"]), f("C", ["comun"])];
  const imgs = [{ id: 103, position: 3 }, { id: 101, position: 1 }, { id: 102, position: 2 }]; // fa, comun, fb
  assertEquals(fotosDeVariantes(filas, imgs, [{ id: 1, sku: "a" }, { id: 2, sku: "B" }, { id: 3, sku: "C" }]),
    [{ variant_id: 1, image_id: 101 }, { variant_id: 2, image_id: 103 }, { variant_id: 3, image_id: 102 }]);
  assertEquals(fotosDeVariantes([f("A", ["x"]), f("B", ["x"])], [{ id: 9, position: 1 }], [{ id: 1, sku: "A" }, { id: 2, sku: "B" }]), []);
});

Deno.test("precios elegidos: reemplazan al sugerido, respetan el mínimo y no aceptan cualquier cosa", () => {
  const f = (sku: string, sug: number | null) => ({ sku, nombre: "X", titulo: sku, atributos: [], valores: [], descripcion_html: null, descripcion: null,
    fotos: [], precio_sugerido: sug, mayorista: 1000, stock: 1, peso: null, alto: null, ancho: null, profundidad: null });
  const r = aplicarPrecios([f("A", 3000), f("B", 3000)], { a: 2500.4 }, new Map());
  assertEquals("filas" in r && r.filas.map((x) => x.precio_sugerido), [2500.4, 3000]);
  assertEquals("error" in aplicarPrecios([f("A", 3000)], { A: 1900 }, new Map([["a", 2000]])), true);
  assertEquals("error" in aplicarPrecios([f("A", 1500)], {}, new Map([["a", 2000]])), true); // el sugerido también respeta el mínimo
  assertEquals("error" in aplicarPrecios([f("A", 3000)], { A: "abc" }, new Map()), true);
  assertEquals("error" in aplicarPrecios([f("A", null)], {}, new Map()), true);
});

Deno.test("marca propia: valida lo que escribe el revendedor", () => {
  assertEquals(marcaTienda("  Majane   Home "), { ok: true, marca: "Majane Home" });
  assertEquals(marcaTienda(""), { ok: true, marca: null });
  assertEquals(marcaTienda("Pret a Home").ok, false);
  assertEquals(marcaTienda("M").ok, false);
});

Deno.test("marca propia: al publicar cambia nombre y descripción de Pret, no toca los de proveedores", () => {
  const fila = (nombre: string, desc: string) => ({ sku: "A", nombre, titulo: nombre, atributos: [], valores: [], descripcion_html: desc, descripcion: null, fotos: [], precio_sugerido: 100, mayorista: 50, stock: 1, peso: null, alto: null, ancho: null, profundidad: null });
  const p = productoParaPublicar([fila("Sábanas Hoteleras 600 H King Size - Pret", "<p>Sábanas Pret A Home. Suaves.</p><p>Juego de Cortinas - Pret&nbsp;</p>")], "Majane Home");
  assertEquals((p.name as Record<string, string>).es, "Sábanas Hoteleras 600 H King Size - Majane Home");
  assertEquals((p.description as Record<string, string>).es, "<p>Sábanas Majane Home. Suaves.</p><p>Juego de Cortinas - Majane Home&nbsp;</p>");
  assertEquals(p.brand, "Majane Home");
  const prov = productoParaPublicar([fila("Toalla Sakura 500 g", "<p>Toalla de algodón.</p>")], "Majane Home");
  assertEquals((prov.name as Record<string, string>).es, "Toalla Sakura 500 g");
  assertEquals(prov.brand, undefined);
  const sin = productoParaPublicar([fila("Mantel - Pret", "x")]);
  assertEquals((sin.name as Record<string, string>).es, "Mantel - Pret");
  assertEquals(sin.brand, undefined);
});

Deno.test("marca propia: en lo ya publicado cambia solo lo que nombra a Pret", () => {
  assertEquals(cambiosDeMarca({ name: { es: "Mantel - Pret" }, description: { es: "Lo edité yo" }, brand: null }, "Majane Home"),
    { name: { es: "Mantel - Majane Home" }, brand: "Majane Home" });
  assertEquals(cambiosDeMarca({ name: { es: "Mantel Majane" }, description: { es: "ok" }, brand: "Pret a Home" }, "Majane Home"), { brand: "Majane Home" });
  assertEquals(cambiosDeMarca({ name: { es: "Mantel - Majane Home" }, description: { es: "ok" }, brand: "Majane Home" }, "Majane Home"), null);
  assertEquals(cambiosDeMarca({ name: { es: "Toalla Sakura" }, description: { es: "x" }, brand: "Sakura" }, "Majane Home"), null);
});
