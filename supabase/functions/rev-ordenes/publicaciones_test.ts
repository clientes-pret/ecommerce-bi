// Correr con: deno test supabase/functions/rev-ordenes/
import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { leerPaginado } from "../_shared/paginar.ts";
import { lineasDeOrden, type OrdenML, skuExacto } from "./logic.ts";
import { publicacionesDeOrden } from "./publicaciones.ts";

interface Fila { id: number; revendedor_id: number; ml_item_id: string; ml_variation_id: number | null; sku: string | null }

/** Base de mentira que, como la API real, nunca devuelve más de 1.000 filas por pedido. */
function base(filas: Fila[], error: string | null = null) {
  return {
    from: () => {
      let r = [...filas];
      let tramo: [number, number] = [0, Infinity];
      const q = {
        select: () => q,
        eq: (c: keyof Fila, v: unknown) => (r = r.filter((f) => f[c] === v), q),
        in: (c: keyof Fila, v: unknown[]) => (r = r.filter((f) => v.includes(f[c])), q),
        order: () => (r.sort((a, b) => a.id - b.id), q),
        range: (d: number, h: number) => (tramo = [d, h], q),
        then: (ok: (x: unknown) => unknown) =>
          ok(error ? { data: null, error: { message: error } } : { data: r.slice(tramo[0], Math.min(tramo[1] + 1, tramo[0] + 1000)), error: null }),
      };
      return q;
    },
  };
}

const fila = (id: number, item: string, variacion: number | null, sku: string | null, revendedor = 14): Fila => ({
  id, revendedor_id: revendedor, ml_item_id: item, ml_variation_id: variacion, sku,
});
const orden = (item: string, variacion: number | null, skuMl: string | null = null): OrdenML => ({
  id: 1, order_items: [{ item: { id: item, variation_id: variacion, seller_sku: skuMl }, quantity: 2 }],
});
const lineas = async (filas: Fila[], o: OrdenML) => {
  const pubs = await publicacionesDeOrden(base(filas), 14, o);
  return lineasDeOrden(o, (i, v) => skuExacto(pubs, i, v), () => null);
};

// 3.900 publicaciones de relleno: el vínculo hecho a mano queda muy lejos de las primeras 1.000.
const relleno = Array.from({ length: 3900 }, (_, i) => fila(i + 1, `MLA${i}`, null, `SKU${i}`));

Deno.test("un vínculo a mano más allá de las 1.000 primeras filas se reconoce", async () => {
  const r = await lineas([...relleno, fila(5000, "MLAMANO", 77, "A-MANO")], orden("MLAMANO", 77, "otro-sku"));
  assertEquals(r.map((l) => [l.sku, l.cantidad, l.reconocida]), [["A-MANO", 2, true]]);
});

Deno.test("no se toma el vínculo de otro revendedor, de otra variación, ni una publicación sin SKU", async () => {
  const filas = [fila(1, "MLAX", 1, "AJENO", 4), fila(2, "MLAX", 2, "OTRA-VARIACION"), fila(3, "MLAX", 3, null), fila(4, "MLAX", null, "SIN-VARIACION")];
  for (const v of [1, 3]) assertEquals((await lineas(filas, orden("MLAX", v)))[0].reconocida, false);
  assertEquals((await lineas(filas, orden("MLAX", null)))[0].sku, "SIN-VARIACION");
});

Deno.test("una publicación con más de 1.000 variaciones se lee entera", async () => {
  const filas = Array.from({ length: 1500 }, (_, i) => fila(i + 1, "MLAV", i + 1, `V${i + 1}`));
  assertEquals((await lineas(filas, orden("MLAV", 1400)))[0].sku, "V1400");
});

Deno.test("si la lectura falla, da error (la orden se reintenta) en vez de seguir sin los vínculos", async () => {
  await assertRejects(() => publicacionesDeOrden(base([], "caída"), 14, orden("MLAX", null)), Error, "rev_publicaciones: caída");
});

Deno.test("leerPaginado: junta todas las páginas y respeta el tope", async () => {
  const todo = Array.from({ length: 6200 }, (_, i) => i);
  const pagina = (d: number, h: number) => Promise.resolve({ data: todo.slice(d, Math.min(h + 1, d + 1000)), error: null });
  assertEquals(await leerPaginado(pagina), todo);
  assertEquals(await leerPaginado(pagina, 5000), todo.slice(0, 5000));
  assertEquals(await leerPaginado(pagina, 1500), todo.slice(0, 1500));
});
