import { assertEquals } from "jsr:@std/assert@1";
import { aplicarVivo, leerEcomm, stockPorSku } from "./stock_vivo.ts";

const fila = {
  fecha_corrida: "2026-12-04T10:00:00Z", stock_actualizado_at: "2026-12-04T09:00:00Z", coverage_days_usado: 30,
  stock_deposito: 100, vel_diaria_deposito: 5, a_reponer_deposito: 50, alerta_deposito: "🟡 BAJO",
  dias_quiebre_deposito: 20, fecha_quiebre_deposito: "2026-12-24",
  stock_full_pret: 20, vel_diaria_full_pret: 4, a_reponer_full_pret: 40, a_reponer_full_pret_sin_tope: 100,
  stock_full_lavan: 0, vel_diaria_full_lavan: 0, a_reponer_full_lavan: 0,
};
const dep = (stock: number, at = "2026-12-04T15:00:00Z") => ({ stock, actualizado_at: at });

Deno.test("recalcula depósito con la fórmula de core.py", () => {
  const r = aplicarVivo(fila, dep(30), undefined, "2026-12-04");
  assertEquals([r.stock_deposito_hoy, r.a_reponer_deposito, r.alerta_deposito, r.fecha_quiebre_deposito],
    [30, 120, "🔴 CRÍTICO", "2026-12-10"]);
});

Deno.test("agotado después del cálculo: sin stock desde hoy", () => {
  const r = aplicarVivo(fila, dep(0), undefined, "2026-12-04");
  assertEquals([r.alerta_deposito, r.fecha_quiebre_deposito, r.a_reponer_deposito], ["🔴 SIN STOCK", "2026-12-04", 150]);
});

Deno.test("un dato anterior al cálculo muestra el stock pero no recalcula", () => {
  const r = aplicarVivo(fila, dep(30, "2026-12-04T09:30:00Z"), undefined, "2026-12-04");
  assertEquals([r.stock_deposito_hoy, r.a_reponer_deposito], [30, 50]);
});

Deno.test("un dato anterior a la foto diaria se ignora", () => {
  assertEquals(aplicarVivo(fila, dep(30, "2026-12-04T08:00:00Z"), undefined, "2026-12-04"), fila);
});

Deno.test("sin ventas no cambia la sugerencia", () => {
  const r = aplicarVivo({ ...fila, vel_diaria_deposito: 0, a_reponer_deposito: null }, dep(3), undefined, "2026-12-04");
  assertEquals([r.stock_deposito_hoy, r.a_reponer_deposito, r.alerta_deposito], [3, null, "🟡 BAJO"]);
});

Deno.test("Full: el tope se corre junto con el stock", () => {
  const r = aplicarVivo(fila, undefined, { full_pret: 10, full_lavan: 0, actualizado_at: "2026-12-04T15:00:00Z" }, "2026-12-04");
  assertEquals([r.stock_full_pret_hoy, r.a_reponer_full_pret, r.a_reponer_full_pret_sin_tope, r.alerta_full_pret],
    [10, 50, 110, "🔴 CRÍTICO FULL Pret"]);
});

Deno.test("SKU repetido no se suma", () => {
  assertEquals(stockPorSku([{ sku: "a-1", total_stock: 3 }, { sku: "A-1 ", total_stock: 5 }, { sku: "B", total_stock: null }]),
    new Map([["A-1", 5]]));
});

Deno.test("lee todas las páginas", async () => {
  const pedir = ((url: string) => {
    const n = Number(new URL(url).searchParams.get("page"));
    return Promise.resolve(new Response(JSON.stringify({ data: { items: [{ variants: [{ sku: `S${n}`, total_stock: n }] }], pagination: { total_pages: 8 } } })));
  }) as typeof fetch;
  assertEquals((await leerEcomm("t", pedir, 0)).size, 8);
});
