// Correr con: deno test supabase/functions/armado-api/
import { assertEquals } from "jsr:@std/assert@1";
import { leerPublicaciones, lineaDeOrden, mlSku } from "./publicaciones.ts";

const ids = (n: number) => Array.from({ length: n }, (_, i) => `MLA${i}`);
const una = (ruta: string) => ({ status: 200, body: { id: ruta.split("/")[2].split("?")[0] } });

Deno.test("de a 20 con la consulta nueva; lo que falla dentro del lote se pide de a una", async () => {
  const rutas: string[] = [];
  const pubs = await leerPublicaciones((ruta) => {
    rutas.push(ruta);
    if (!ruta.startsWith("/items/bulk?ids=")) return Promise.resolve(una(ruta));
    const l = ruta.slice("/items/bulk?ids=".length).split("&")[0].split(",");
    return Promise.resolve({ status: 200, body: l.map((id) => ({ status_code: id === "MLA3" ? 500 : 200, body: { id } })) });
  }, ids(25), ["id", "pictures"]);
  assertEquals(pubs.size, 25);
  assertEquals(rutas.length, 3);
  assertEquals(rutas[0].endsWith("&attributes=status_code,body.id,body.pictures"), true);
  assertEquals(rutas[2], "/items/MLA3?attributes=id,pictures");
});

Deno.test("si ML rechaza la lectura de a varias, se lee todo de a una", async () => {
  const pubs = await leerPublicaciones((r) => Promise.resolve(r.startsWith("/items/bulk") ? { status: 403, body: null } : una(r)), ids(45));
  assertEquals(pubs.size, 45);
});

Deno.test("una publicación que no se puede leer no frena a las demás", async () => {
  const pubs = await leerPublicaciones((r) => Promise.resolve(r.startsWith("/items/bulk") || r.includes("MLA1?") ? { status: 403, body: null } : una(r)), ids(3));
  assertEquals([...pubs.keys()].sort(), ["MLA0", "MLA2"]);
});

Deno.test("SKU: campo clásico, atributo, y respaldo de la orden por publicación y variante", () => {
  assertEquals(mlSku({ seller_custom_field: " A " }), "A");
  assertEquals(mlSku({ attributes: [{ id: "SELLER_SKU", value_name: "B" }] }), "B");
  const orden = { order_items: [
    { item: { id: "MLA1", variation_id: 5, seller_sku: "ROJO", variation_attributes: [{ value_name: "Rojo" }] } },
    { item: { id: "MLA1", variation_id: 6, seller_sku: "AZUL" } },
    { item: { id: "MLA2", variation_id: null, seller_sku: "SOLO" } },
  ] };
  assertEquals(lineaDeOrden(orden, "MLA1", 5), { sku: "ROJO", variante: ["Rojo"] });
  assertEquals(lineaDeOrden(orden, "MLA1", "6").sku, "AZUL");
  assertEquals(lineaDeOrden(orden, "MLA2", 0).sku, "SOLO");
  assertEquals(lineaDeOrden(null, "MLA2", null), { sku: "", variante: [] });
});
