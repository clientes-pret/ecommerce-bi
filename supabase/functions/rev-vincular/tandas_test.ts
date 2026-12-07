import { assertEquals } from "jsr:@std/assert@1";
import { completarPorProductoDeUsuario, type VinculoML } from "./logic.ts";
import { anotarSkus, resolver, separar } from "./tandas.ts";

const fila = (id: string, sku: string | null, up?: string): VinculoML => ({
  ml_item_id: id, ml_variation_id: null, sku_ml: sku, precio: 1, estado_ml: "active", ...(up ? { producto_usuario: up } : {}),
});

function porTandas(tandas: VinculoML[][]) {
  const skus: Record<string, string | null> = {};
  const listas: VinculoML[] = [];
  const pendientes: VinculoML[] = [];
  for (const t of tandas) {
    anotarSkus(skus, t);
    const s = separar(t);
    listas.push(...s.listas);
    pendientes.push(...s.pendientes);
  }
  return [...listas, ...resolver(pendientes, skus)];
}
const ordenar = (f: VinculoML[]) => [...f].sort((a, b) => a.ml_item_id.localeCompare(b.ml_item_id));

Deno.test("por tandas da lo mismo que leyendo todo junto, aunque el SKU esté en una tanda posterior", () => {
  const todas = [fila("1", null, "A"), fila("2", null, "B"), fila("3", null), fila("4", "X", "A"), fila("5", "Y", "B"), fila("6", "Z", "B"), fila("7", null, "C")];
  const junto = ordenar(completarPorProductoDeUsuario(todas));
  assertEquals(ordenar(porTandas([todas.slice(0, 3), todas.slice(3, 5), todas.slice(5)])), junto);
  assertEquals(junto[0].sku_ml, "X");
  assertEquals(junto[1].sku_ml, null); // SKU distintos: no se adivina
});
