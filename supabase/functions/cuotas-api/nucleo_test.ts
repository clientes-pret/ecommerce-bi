// deno test --allow-read supabase/functions/cuotas-api/nucleo_test.ts
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { cuerpoNuevo, type Deps, nombreFamilia, Pedido, publicar, revisar } from "./nucleo.ts";
import { precioNuevo } from "./cuotas-calc.js";

const CONFIG = { recargo_3: 13.6, recargo_6: 22.2, recargo_12: 41.5, base: "hoy" };
const PRODUCTO = { up: "MLAU1", sku: "S1", titulo: "Sábana", tienen: ["C"], origen_item: "MLA1", origen_opcion: "C", origen_lista: 60000, origen_hoy: 50000 };
const ORIGEN = {
  id: "MLA1", title: "Sábana", status: "active", user_product_id: "MLAU1", listing_type_id: "gold_special", tags: [], price: 60000,
  available_quantity: 4, category_id: "MLA30", pictures: [{ id: "F1" }], shipping: { mode: "me2", logistic_type: "cross_docking" },
};

function falso(opciones: { crear?: () => any; quedo?: Record<string, unknown>; extra?: any[] } = {}) {
  const llamadas: [string, string, any][] = [];
  const filas = new Map<string, any>();
  const items: Record<string, any> = { MLA1: ORIGEN, ...Object.fromEntries((opciones.extra ?? []).map((i) => [i.id, i])) };
  const d: Deps = {
    ml(metodo, path, cuerpo: any) {
      llamadas.push([metodo, path, cuerpo]);
      const ok = (body: any, status = 200) => Promise.resolve({ status, body });
      if (path.includes("/items/search")) return ok({ results: Object.keys(items) });
      if (path.includes("/sale_price")) return ok({ amount: 50000 });
      if (path.includes("/listing_prices")) return ok({ sale_fee_amount: 10000 });
      if (metodo === "POST") {
        if (opciones.crear) return Promise.resolve(opciones.crear());
        items.MLA9 = { id: "MLA9", status: "active", user_product_id: "MLAU1", listing_type_id: cuerpo.listing_type_id, tags: cuerpo.tags ?? [], permalink: "http://x", ...opciones.quedo };
        return ok({ id: "MLA9" }, 201);
      }
      if (metodo === "PUT") return ok({});
      return ok(items[path.split("/")[2].split("?")[0]]);
    },
    vendedor: () => Promise.resolve("1"),
    producto: () => Promise.resolve({ ...PRODUCTO }),
    config: () => Promise.resolve(CONFIG),
    guardarConfig: (c) => Promise.resolve(c),
    publicacion: (up, o) => Promise.resolve(filas.get(up + o) ?? null),
    tomar: (f: any) => Promise.resolve(!filas.has(f.up + f.opcion) && !!filas.set(f.up + f.opcion, { ...f, estado: "publicando" })),
    cambiar: (up, o, c) => Promise.resolve(filas.set(up + o, { ...filas.get(up + o), ...c }).get(up + o)),
    soltar: (up, o) => Promise.resolve(void filas.delete(up + o)),
    esperar: () => Promise.resolve(),
  };
  return { d, llamadas, filas, creaciones: () => llamadas.filter(([m]) => m === "POST").length };
}
const pedido = (opcion: string, precio: number) => ({ up: "MLAU1", opcion, precio });
const quien = { nombre: "Prueba" };

Deno.test("la copia de las cuentas es igual a la de la pantalla", async () => {
  const leer = (r: string) => Deno.readTextFile(new URL(r, import.meta.url));
  assertEquals(await leer("./cuotas-calc.js"), await leer("../../../reposicion/dashboard/kits/cuotas-calc.js"));
});

Deno.test("precios: sobre la Clásica de hoy o de lista, y desde una Premium", () => {
  assertEquals(precioNuevo(PRODUCTO, "3", CONFIG), 56800);
  assertEquals(precioNuevo(PRODUCTO, "6", { ...CONFIG, base: "lista" }), 73320);
  assertEquals(precioNuevo({ origen_opcion: "6", origen_lista: 61100, origen_hoy: 61100 }, "C", CONFIG), 50000);
});

Deno.test("revisar propone solo lo que falta", async () => {
  const r = await revisar(falso().d, { up: "MLAU1" });
  assertEquals(Object.keys(r.precios), ["3", "6", "12"]);
  assertEquals(r.precios["3"], { precio: 56800, cargo: 10000, te_queda: 46800 });
});

Deno.test("publica 3 cuotas sobre el mismo producto", async () => {
  const f = falso();
  const r = await publicar(f.d, pedido("3", 56800), quien);
  assertEquals(r.publicacion.estado, "publicada");
  const [, path, cuerpo] = f.llamadas.find(([m]) => m === "POST")!;
  assertEquals(path, "/user-products/MLAU1/items");
  assertEquals([cuerpo.listing_type_id, cuerpo.tags, cuerpo.price, cuerpo.available_quantity], ["gold_pro", ["3x_campaign"], 56800, 4]);
  // ML rechazó estos (8/12/2026): los hereda del producto.
  assertEquals(["condition", "pictures", "attributes"].filter((k) => k in cuerpo), []);
  assert(!("local_pick_up" in cuerpo.shipping));
  // La creada no trajo SKU: se le pone.
  assert(f.llamadas.some(([m, p, c]) => m === "PUT" && p === "/items/MLA9" && c.attributes[0].value_name === "S1"));
});

Deno.test("no manda la campaña de cuotas del origen (ML la rechaza)", () => {
  const origen = { ...ORIGEN, sale_terms: [
    { id: "WARRANTY_TYPE", value_name: "Garantía del vendedor" },
    { id: "INSTALLMENTS_CAMPAIGN", value_name: "3x campaign" },
  ] };
  const c = cuerpoNuevo(origen, "MLAU1", 60000, "12");
  assertEquals(c.sale_terms, [{ id: "WARRANTY_TYPE", value_name: "Garantía del vendedor" }]);
  assertEquals(c.tags, ["12x_campaign"]);
});

Deno.test("producto de publicación con variantes: reintenta con nombre de familia", async () => {
  let intentos = 0;
  const f = falso({ crear: () => {
    intentos++;
    if (intentos === 1) return { status: 400, body: { message: "Error getting resource /decorations/build-title ... message:family_name must not be blank, error:bad_request" } };
    return { status: 400, body: { message: "otro" } };
  } });
  await assertRejects(() => publicar(f.d, pedido("3", 56800), quien), Pedido, "otro");
  const posts = f.llamadas.filter(([m]) => m === "POST");
  assertEquals(posts.length, 2);
  assert(!("family_name" in posts[0][2]));
  assertEquals(posts[1][2].family_name, "Sábana");
});

Deno.test("nombre de familia: sin la variante al final y hasta 60 letras", () => {
  const item = { title: "Sabanas Danubio Colors 200 Hilos King Size 200 X 200 Verde", variations: [
    { user_product_id: "U1", attribute_combinations: [{ value_name: "Verde" }, { value_name: "Colores" }] },
  ] };
  assertEquals(nombreFamilia(item, "U1"), "Sabanas Danubio Colors 200 Hilos King Size 200 X 200");
  const largo = nombreFamilia({ title: "Acolchado Simil Plumón Hotelero Premium Queen Con Fundas Pret Blanco Liso Extra" }, "U9");
  assert(largo.length <= 60 && !largo.endsWith(" "));
});

Deno.test("no repite una opción que ya existe en Mercado Libre", async () => {
  const f = falso({ extra: [{ id: "MLA2", status: "paused", user_product_id: "MLAU1", listing_type_id: "gold_pro", tags: [] }] });
  await assertRejects(() => publicar(f.d, pedido("6", 61100), quien), Error, "ya tiene 6 cuotas");
  assertEquals(f.creaciones(), 0);
});

Deno.test("mira todos los productos de ML del mismo SKU antes de publicar", async () => {
  const f = falso();
  f.d.producto = () => Promise.resolve({ ...PRODUCTO, ups: ["MLAU1", "MLAU2"] });
  await revisar(f.d, { up: "MLAU1" });
  assertEquals(f.llamadas.filter(([, p]) => p.includes("/items/search")).map(([, p]) => p.split("user_product_id=")[1].split("&")[0]), ["MLAU1", "MLAU2"]);
});

Deno.test("no publica dos veces ni con un precio disparatado", async () => {
  const f = falso();
  await assertRejects(() => publicar(f.d, pedido("3", 5680), quien), Error, "muy lejos");
  assertEquals(f.creaciones(), 0);
  await publicar(f.d, pedido("3", 56800), quien);
  await assertRejects(() => publicar(f.d, pedido("3", 56800), quien));
  assertEquals(f.creaciones(), 1);
});

Deno.test("si ML la rechaza no queda nada trabado", async () => {
  const f = falso({ crear: () => ({ status: 400, body: { message: "falta algo" } }) });
  await assertRejects(() => publicar(f.d, pedido("3", 56800), quien), Error, "falta algo");
  assertEquals(f.filas.size, 0);
});

Deno.test("código de barras repetido: error de ese producto solo, la tanda sigue", async () => {
  // Respuesta real de ML del 15/12/2026 (PAH-SPH1BLANCO), con los avisos de atributos no modificables delante.
  const f = falso({ crear: () => ({ status: 400, body: { message: "Validation error", cause: [
    { message: "Attribute [PACKAGE_HEIGHT] ignored because it is not modifiable." },
    { message: "Ingresá un código universal que no hayas usado en la publicación de otra categoría." },
  ] } }) });
  const e = await assertRejects(() => publicar(f.d, pedido("3", 56800), quien), Pedido);
  assertEquals(e.frenar, false);
  assert(e.message.includes("código de barras de S1 está repetido"));
  assertEquals(f.filas.size, 0);
  // Cualquier otro rechazo sigue frenando la tanda.
  const g = falso({ crear: () => ({ status: 400, body: { message: "falta algo" } }) });
  assertEquals((await assertRejects(() => publicar(g.d, pedido("3", 56800), quien), Pedido)).frenar, true);
});

Deno.test("si no se sabe qué pasó, queda para revisar", async () => {
  const f = falso({ crear: () => ({ status: 500, body: null }) });
  await assertRejects(() => publicar(f.d, pedido("3", 56800), quien), Error, "No sé si");
  assertEquals(f.filas.get("MLAU13").estado, "revisar");
});

Deno.test("si queda en otras cuotas o en otro producto, se pausa", async () => {
  for (const quedo of [{ tags: [] }, { user_product_id: "MLAU2" }]) {
    const f = falso({ quedo });
    await assertRejects(() => publicar(f.d, pedido("3", 56800), quien), Error, "La dejé pausada");
    assert(f.llamadas.some(([m, p, c]) => m === "PUT" && p === "/items/MLA9" && c.status === "paused"));
    assertEquals(f.filas.get("MLAU13").estado, "revisar");
  }
});
