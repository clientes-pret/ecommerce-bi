// deno test --allow-read reposicion/tests/mkt_precio_auto_test.ts
// deno-lint-ignore-file no-explicit-any
import { automatico, planEscalonado, tocadoAMano } from "../../supabase/functions/marketing-api/nucleo.ts";
import { CONFIG_BASE } from "../../supabase/functions/marketing-api/precios-calc.js";
import { frenoDeDatos, tocaHoy } from "../mkt_precio_auto_core.ts";

const igual = (a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`esperaba ${JSON.stringify(b)} y dio ${JSON.stringify(a)}`); };
const MEDIOS = [{ medio: "Tarjeta de crédito", cuotas: 12, pct: 27.09 }];
const CFG = { ...CONFIG_BASE, impuestos_pct: 0, lista_modo: "actual", decide: "minimo" };
const V = { id: 1, nombre: "", sku: "A", stock: 5, costo: 20000, precio: 60000, promo: 48000 };

Deno.test("no se mueve más de 10 % por vuelta, y la lista fija no cambia", () => {
  const n: any = planEscalonado(V, CFG, MEDIOS, "rojo"); // el cálculo completo daría ~31.600
  igual([n.lista, n.promo, n.escalonado], [60000, 43200, true]);
  const sube: any = planEscalonado({ ...V, promo: 25000 }, CFG, MEDIOS, "rojo");
  igual([sube.lista, sube.promo], [60000, 27500]);
});

Deno.test("no pisa lo tocado a mano ni lo deshecho", () => {
  igual(tocadoAMano(V, undefined), false);
  igual(tocadoAMano(V, { estado: "aplicado", precio_despues: 60000, promo_despues: 48000 }), false);
  igual(tocadoAMano(V, { estado: "aplicado", precio_despues: 60000, promo_despues: 45000 }), true);
  igual(tocadoAMano(V, { estado: "deshecho", precio_despues: 60000, promo_despues: 45000 }), true);
});

Deno.test("automático: escribe solo lo que corresponde y lo registra como Automático", async () => {
  const escritos: number[] = [], filas: any[] = [];
  const deps: any = {
    productos: async () => [{ id: 7, nombre: "P", variantes: [V, { ...V, id: 2, stock: 0 }, { ...V, id: 3 }] }],
    escribir: async (_p: number, v: number, precio: number, promo: number | null) => { escritos.push(v); return { precio, promo }; },
    estrategia: async () => ({ id: 1, nombre: "E", config: CFG }), comisiones: async () => MEDIOS,
    registrar: async (f: any[]) => { filas.push(...f); return [{ id: filas.length }]; }, marcar: async () => {}, reflejar: async () => {},
  };
  const pedido = { estrategia_id: 1, lote: "x", productos: [{ product_id: 7, color: "rojo" }], ultimos: new Map([[3, { estado: "deshecho", precio_despues: 1, promo_despues: 1 }]]) };
  const simulado = await automatico(deps, { ...pedido, escribir: false });
  igual([simulado.cambiados, escritos.length], [1, 0]);
  await automatico(deps, { ...pedido, escribir: true });
  igual([escritos, filas[0].usuario_nombre, filas[0].usuario], [[1], "Automático", null]);
});

Deno.test("sin visitas en un día no se reajusta; con datos completos sí", () => {
  const dias = ["01", "02", "03", "04", "05", "06", "07"].map((d) => ({ fecha: `2026-12-${d}`, visitas: 8000 }));
  const base = { hoy: "2026-12-08", actualizado: ["2026-12-08T09:00:00Z"], ahora: Date.parse("2026-12-08T13:00:00Z") };
  igual(frenoDeDatos({ ...base, visitas: dias }), null);
  if (!frenoDeDatos({ ...base, visitas: dias.slice(0, 6) })) throw new Error("debía frenar");
  if (!frenoDeDatos({ ...base, visitas: dias, actualizado: ["2026-12-05T09:00:00Z"] })) throw new Error("debía frenar");
});

Deno.test("toca uno de cada 5 días", () => {
  igual(Array.from({ length: 10 }, (_, i) => tocaHoy(new Date(Date.UTC(2026, 11, 1 + i, 13)), 5)).filter(Boolean).length, 2);
});

Deno.test("automático: las variantes de la misma medida quedan iguales (el paso más bajo)", async () => {
  const escritos = new Map<number, [number, number | null]>();
  const deps: any = {
    productos: async () => [{ id: 7, nombre: "P", variantes: [
      { ...V, medida: "Queen" }, { ...V, id: 2, promo: 52000, medida: "Queen" }, { ...V, id: 3, costo: 40000, medida: "King" }] }],
    escribir: async (_p: number, v: number, precio: number, promo: number | null) => { escritos.set(v, [precio, promo]); return { precio, promo }; },
    estrategia: async () => ({ id: 1, nombre: "E", config: CFG }), comisiones: async () => MEDIOS,
    registrar: async (f: any[]) => f.map((x, i) => ({ id: i + 1, ...x })), marcar: async () => {}, reflejar: async () => {},
    preciosML: async () => new Map(),
  };
  await automatico(deps, { estrategia_id: 1, lote: "x", productos: [{ product_id: 7, color: "rojo" }], ultimos: new Map(), escribir: true });
  igual(escritos.get(1), [60000, 43200]);
  igual(escritos.get(2), [60000, 43200]);   // estaba en 52.000: baja al paso de la otra
});

Deno.test("automático: al igualar nunca deja un color a pérdida", async () => {
  const escritos = new Map<number, [number, number | null]>();
  const deps: any = {
    productos: async () => [{ id: 7, nombre: "P", variantes: [
      { ...V, costo: 6000, precio: 30000, promo: 20000, medida: "" }, { ...V, id: 2, costo: 13000, precio: 30000, promo: 20000, medida: "" }] }],
    escribir: async (_p: number, v: number, precio: number, promo: number | null) => { escritos.set(v, [precio, promo]); return { precio, promo }; },
    estrategia: async () => ({ id: 1, nombre: "E", config: CFG }), comisiones: async () => MEDIOS,
    registrar: async (f: any[]) => f.map((x, i) => ({ id: i + 1, ...x })), marcar: async () => {}, reflejar: async () => {},
    preciosML: async () => new Map(),
  };
  await automatico(deps, { estrategia_id: 1, lote: "x", productos: [{ product_id: 7, color: "rojo" }], ultimos: new Map(), escribir: true });
  const [a, b] = [escritos.get(1)!, escritos.get(2)!];
  igual(a, b);
  const fin = a[1] ?? a[0];
  if (fin * (1 - 0.2709) < 13000) throw new Error(`a pérdida: ${fin}`);
});

Deno.test("sin tope por vuelta: va directo al precio de la estrategia", () => {
  const n: any = planEscalonado(V, { ...CFG, sin_tope: true }, MEDIOS, "rojo");
  igual(n.escalonado, undefined);
  if (!(n.promo < 43200)) throw new Error("debía bajar más de 10 %");
});

Deno.test("automático: los colores sin stock toman el precio de su medida; sin colores con stock no se tocan", async () => {
  const escritos = new Map<number, [number, number | null]>();
  const deps: any = {
    productos: async () => [{ id: 7, nombre: "P", variantes: [
      { ...V, medida: "Queen" }, { ...V, id: 2, stock: 0, promo: 30000, medida: "Queen" },
      { ...V, id: 3, stock: 0, medida: "King" }] }],
    escribir: async (_p: number, v: number, precio: number, promo: number | null) => { escritos.set(v, [precio, promo]); return { precio, promo }; },
    estrategia: async () => ({ id: 1, nombre: "E", config: CFG }), comisiones: async () => MEDIOS,
    registrar: async (f: any[]) => f.map((x, i) => ({ id: i + 1, ...x })), marcar: async () => {}, reflejar: async () => {},
    preciosML: async () => new Map(),
  };
  await automatico(deps, { estrategia_id: 1, lote: "x", productos: [{ product_id: 7, color: "rojo" }], ultimos: new Map(), escribir: true });
  igual(escritos.get(2), escritos.get(1));
  igual(escritos.has(3), false);
});
