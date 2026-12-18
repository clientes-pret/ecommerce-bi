// Pruebas del cambio de precios con una tienda de mentira.  Correr:  deno test --allow-read supabase/functions/marketing-api/nucleo_test.ts
// deno-lint-ignore-file no-explicit-any
import { aplicar, deshacer, type Deps, leerProducto, leerVariante, revisar } from "./nucleo.ts";
import { CONFIG_BASE } from "./precios-calc.js";

const igual = (a: unknown, b: unknown, msg = "") => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg} esperaba ${JSON.stringify(b)} y dio ${JSON.stringify(a)}`); };
const MEDIOS = [{ medio: "Transferencia", cuotas: 1, pct: 1.34 }];
const CONFIG = { ...CONFIG_BASE, decide: "minimo", roi_min: 15, impuestos_pct: 0, publicidad_pct: 0 };
const LOTE = "11111111-2222-3333-4444-555555555555";
const QUIEN = { id: "u1", nombre: "Prueba" };

function tienda(opciones: { fallaEn?: number; guardaOtro?: number; config?: any; ml?: Record<string, any> } = {}) {
  const variantes = [
    { id: 11, nombre: "A", sku: "A", stock: 3, costo: 20000, precio: 50000 as number | null, promo: 40000 as number | null },
    { id: 12, nombre: "B", sku: "B", stock: 1, costo: null, precio: 50000, promo: null },
    { id: 13, nombre: "C", sku: "C", stock: 1, costo: 10000, precio: 30000, promo: 25000 },
  ];
  const escritos: any[] = [], registro: any[] = [], reflejos: any[] = [];
  const deps: Deps = {
    productos: (ids) => Promise.resolve(ids.includes(1) ? [{ id: 1, nombre: "Sábanas", variantes: structuredClone(variantes) }] : []),
    escribir: (_p, vid, precio, promo) => {
      if (opciones.fallaEn === vid) return Promise.reject(new Error("422"));
      const v = variantes.find((x) => x.id === vid)!;
      v.precio = precio; v.promo = opciones.guardaOtro === vid ? null : promo;
      escritos.push([vid, v.precio, v.promo]);
      return Promise.resolve({ precio: v.precio, promo: v.promo });
    },
    estrategia: (id) => Promise.resolve(id === 7 ? { id: 7, nombre: "Prueba", config: opciones.config ?? CONFIG } : null),
    comisiones: () => Promise.resolve(MEDIOS),
    registrar: (filas) => Promise.resolve(filas.map((f) => { const g = { id: registro.length + 1, ...f }; registro.push(g); return g; })),
    marcar: (id, campos) => { Object.assign(registro.find((r) => r.id === id), campos); return Promise.resolve(); },
    cambiosDeLote: (lote) => Promise.resolve(structuredClone(registro.filter((r) => r.lote === lote && r.estado === "aplicado"))),
    reflejar: (pid, precios, est) => { reflejos.push([pid, [...precios.keys()], est]); return Promise.resolve(); },
    preciosML: (skus) => Promise.resolve(new Map(skus.filter((k) => opciones.ml?.[k]).map((k) => [k, opciones.ml![k]]))),
  };
  return { deps, variantes, escritos, registro, reflejos };
}
// Lo que la pantalla manda al confirmar: exactamente lo que devolvió "revisar".
async function confirmados(deps: Deps) {
  const r = await revisar(deps, { estrategia_id: 7, productos: [{ product_id: 1, color: "killer" }] });
  return r.productos[0].variantes.filter((v: any) => v.cambia).map((v: any) => ({ product_id: 1, color: "killer", variant_id: v.id, precio_antes: v.precio_antes, promo_antes: v.promo_antes, lista: v.lista, promo: v.promo }));
}

Deno.test("la copia de las cuentas de la función es igual a la de la pantalla", async () => {
  const copia = await Deno.readTextFile(new URL("./precios-calc.js", import.meta.url));
  const original = await Deno.readTextFile(new URL("../../../reposicion/dashboard/marketing/precios-calc.js", import.meta.url));
  if (copia !== original) throw new Error("precios-calc.js quedó distinto: copiar el de la pantalla a la función");
});

Deno.test("leer variante: el promocional que no es menor que el precio no cuenta", () => {
  igual(leerVariante({ id: 1, price: "100.00", promotional_price: "100.00", cost: null, values: [{ es: "Rojo" }] }).promo, null);
  igual(leerVariante({ id: 1, price: "100.00", promotional_price: "80.00", values: [] }).promo, 80);
});

Deno.test("revisar calcula con los datos de la tienda y no escribe", async () => {
  const t = tienda();
  const r = await revisar(t.deps, { estrategia_id: 7, productos: [{ product_id: 1, color: "killer" }, { product_id: 99, color: "rojo" }] });
  igual(r.faltan, [99]);
  const [a, b] = r.productos[0].variantes as any[];
  igual([a.lista, a.promo, a.cambia], [41800, 33400, true]);
  igual(b.motivo, "sin costo");
  igual([t.escritos.length, t.registro.length], [0, 0]);
});

Deno.test("aplicar cambia solo lo confirmado y deja registro", async () => {
  const t = tienda();
  const cambios = await confirmados(t.deps);
  const r = await aplicar(t.deps, { estrategia_id: 7, lote: LOTE, cambios }, QUIEN);
  igual(r.resultados.map((x) => x.ok), [true, true]);
  igual(t.escritos[0], [11, 41800, 33400]);
  igual(t.registro.map((x) => [x.variant_id, x.precio_antes, x.promo_antes, x.precio_despues, x.estado, x.usuario_nombre])[0], [11, 50000, 40000, 41800, "aplicado", "Prueba"]);
  igual(t.reflejos, [[1, [11, 13], 7]]);
});

Deno.test("no pisa un precio que cambió desde la revisión, ni acepta números que no salen de la cuenta", async () => {
  const t = tienda();
  const cambios = await confirmados(t.deps);
  t.variantes[0].promo = 39000;                                  // alguien lo tocó en el admin
  cambios[1] = { ...cambios[1], promo: 1, lista: 2 };            // pantalla adulterada
  const r = await aplicar(t.deps, { estrategia_id: 7, lote: LOTE, cambios }, QUIEN);
  igual(r.resultados.map((x) => x.ok), [false, false]);
  igual([t.escritos.length, t.registro.length], [0, 0]);
});

Deno.test("si la tienda rechaza uno, queda marcado y los demás siguen", async () => {
  const t = tienda({ fallaEn: 11 });
  const r = await aplicar(t.deps, { estrategia_id: 7, lote: LOTE, cambios: await confirmados(t.deps) }, QUIEN);
  igual(r.resultados.map((x) => x.ok), [false, true]);
  igual(t.registro.map((x) => x.estado), ["error", "aplicado"]);
});

Deno.test("si la tienda guarda algo distinto se avisa y se puede deshacer", async () => {
  const t = tienda({ guardaOtro: 11 });
  const r = await aplicar(t.deps, { estrategia_id: 7, lote: LOTE, cambios: await confirmados(t.deps) }, QUIEN);
  igual(r.resultados[0].ok, false);
  igual([t.registro[0].estado, t.registro[0].promo_despues], ["aplicado", null]);
});

Deno.test("deshacer vuelve al precio anterior, salvo que haya vuelto a cambiar", async () => {
  const t = tienda();
  await aplicar(t.deps, { estrategia_id: 7, lote: LOTE, cambios: await confirmados(t.deps) }, QUIEN);
  t.variantes[2].precio = 99999;                                 // la C se volvió a tocar después
  const r = await deshacer(t.deps, { lote: LOTE }, QUIEN);
  igual(r.resultados.map((x) => x.ok), [true, false]);
  igual(r.quedan, 0);
  igual([t.variantes[0].precio, t.variantes[0].promo, t.variantes[2].precio], [50000, 40000, 99999]);
  igual(t.registro.map((x) => x.estado), ["deshecho", "no_deshecho"]);
  igual((await deshacer(t.deps, { lote: LOTE }, QUIEN)).resultados, []);   // no se deshace dos veces
});

Deno.test("límites del pedido", async () => {
  const t = tienda();
  const falla = async (f: () => Promise<unknown>) => { try { await f(); } catch (e) { return (e as Error).message; } throw new Error("debía fallar"); };
  await falla(() => aplicar(t.deps, { estrategia_id: 7, lote: LOTE, cambios: Array(41).fill({}) }, QUIEN));
  await falla(() => aplicar(t.deps, { estrategia_id: 7, lote: "x", cambios: [{} as any] }, QUIEN));
  await falla(() => revisar(t.deps, { estrategia_id: 8, productos: [{ product_id: 1, color: "rojo" }] }));
});

Deno.test("referencia Mercado Libre: revisar usa el precio de ML del SKU y aplicar lo confirma igual", async () => {
  const hoy = new Date().toISOString();
  const t = tienda({ config: { ...CONFIG, referencia: "ml", ml_pct: 5, off_pct: 20, redondeo: 100 }, ml: { C: { c6: 30000, clasica_tachado: 34000, visto_at: hoy } } });
  const r = await revisar(t.deps, { estrategia_id: 7, productos: [{ product_id: 1, color: "killer" }] });
  const c: any = r.productos[0].variantes.find((v: any) => v.id === 13);
  igual([c.usa_ml, c.ml_tipo, c.promo, c.lista], [true, "6", 28500, 32300]); // 30.000 × 0,95 y 34.000 × 0,95
  const a: any = r.productos[0].variantes.find((v: any) => v.id === 11);
  igual(a.usa_ml, undefined, "sin precio de ML se calcula por costo");
  const cambios = await confirmados(t.deps);
  const res = await aplicar(t.deps, { estrategia_id: 7, lote: LOTE, cambios }, QUIEN);
  igual(res.resultados.every((x: any) => x.ok), true);
  igual(t.variantes.find((v) => v.id === 13)!.promo, 28500);
});

Deno.test("leer producto: la medida es todo lo que no es color", () => {
  const p = leerProducto({ id: 1, name: { es: "Mantel" }, attributes: [{ es: "Color" }, { es: "Plaza/Medida/Talle" }],
    variants: [{ id: 1, price: "100", values: [{ es: "Azul" }, { es: "150 x 250 cm" }] }] });
  igual(p.variantes[0].medida, "150 x 250 cm");
});

Deno.test("revisar y aplicar: misma medida, mismo precio (el más bajo)", async () => {
  const t = tienda();
  t.variantes[1].costo = 19000;
  for (const v of t.variantes as any[]) v.medida = "Queen";
  const r = await revisar(t.deps, { estrategia_id: 7, productos: [{ product_id: 1, color: "killer" }] });
  const vs = r.productos[0].variantes as any[];
  igual(vs[0].promo ?? vs[0].lista, vs[1].promo ?? vs[1].lista);
  igual(vs[0].promo ?? vs[0].lista, vs[2].promo ?? vs[2].lista);
  igual(vs[0].unificado, true);
  const res = await aplicar(t.deps, { estrategia_id: 7, lote: LOTE, cambios: await confirmados(t.deps) }, QUIEN);
  igual(res.resultados.every((x) => x.ok), true);
  igual(new Set(t.variantes.map((v) => `${v.precio}|${v.promo}`)).size, 1);
});
