import { assertEquals } from "jsr:@std/assert@1";
import { aporteML, claveDe, type Config, consultaSalir, cuerpoEntrar, decidir, deduplicar, leerConfig, POR_AUTO, precioDe, precioLealtad, puedeVerPromos, rangoDeError, stockRelampago } from "./promos.ts";

const cfg = (x: Partial<Config> = {}): Config => ({ margen_min: 10, auto: true, relampago: "manual", relampago_fijo: null, ...x });

Deno.test("puedeVerPromos: admin, Florinda, Casapinar y Pinarhome sí, otros no", () => {
  assertEquals([puedeVerPromos(true, null), puedeVerPromos(false, 4), puedeVerPromos(false, 7), puedeVerPromos(false, 14), puedeVerPromos(false, 15), puedeVerPromos(false, null)], [true, true, true, true, false, false]);
});

Deno.test("precioDe: participando usa el precio de la promo; si hay rango, el más alto; descarta 'descuentos' más caros", () => {
  assertEquals(precioDe({ type: "DEAL", status: "started", price: 900, max_discounted_price: 950 }, 1000), 900);
  assertEquals(precioDe({ type: "DEAL", status: "candidate", max_discounted_price: 950, suggested_discounted_price: 900 }, 1000), 950);
  assertEquals(precioDe({ type: "LIGHTNING", status: "candidate", suggested_discounted_price: 800 }, 1000), 800);
  assertEquals(precioDe({ type: "SMART", status: "candidate", price: 850 }, 1000), 850);
  assertEquals(precioDe({ type: "DEAL", status: "candidate", suggested_discounted_price: 1200 }, 1000), null);
  assertEquals(precioDe({ type: "DEAL", status: "candidate" }, 1000), null);
});

Deno.test("aporteML: % de ML sobre el precio original", () => {
  assertEquals(aporteML({ type: "SMART", meli_percentage: 5, original_price: 20000 }, 19000), 1000);
  assertEquals(aporteML({ type: "SMART", meli_percentage: 0 }, 19000), 0);
  assertEquals(aporteML({ type: "SMART", meli_percentage: 10 }, 15000), 1500);
});

Deno.test("deduplicar: una sola relámpago, la de mejor estado", () => {
  const r = deduplicar([{ type: "LIGHTNING", status: "candidate", ref_id: "a" }, { type: "LIGHTNING", status: "started", ref_id: "b" }, { type: "DEAL", id: "x" }]);
  assertEquals(r.map((p) => `${p.type}:${p.ref_id ?? p.id}`), ["DEAL:x", "LIGHTNING:b"]);
  assertEquals(claveDe({ type: "SMART", id: "P1", offer_id: "O1" }), "SMART|P1|O1");
});

Deno.test("decidir: entra si cumple, sale si dejó de cumplir, respeta lo hecho a mano", () => {
  const f = (x: Record<string, unknown>) => ({ clave: "k", tipo: "DEAL", estado: "candidate", margen_pct: 12, fin: null, ...x });
  assertEquals(decidir(f({}), cfg(), null), "entrar");
  assertEquals(decidir(f({ margen_pct: 8 }), cfg(), null), null);
  assertEquals(decidir(f({}), cfg({ auto: false }), null), null);
  assertEquals(decidir(f({ estado: "started", margen_pct: 8 }), cfg(), null), "salir");
  assertEquals(decidir(f({ estado: "started", margen_pct: 12 }), cfg(), null), null);
  assertEquals(decidir(f({ margen_pct: null }), cfg(), null), null);
  // A mano manda: no vuelve a entrar a una que la persona dejó, ni saca una en la que la persona entró.
  assertEquals(decidir(f({}), cfg(), { accion: "salir", por: "x@y.com", ok: true }), null);
  assertEquals(decidir(f({ estado: "started", margen_pct: 2 }), cfg(), { accion: "entrar", por: "x@y.com", ok: true }), null);
  // Un rechazo del automático no se reintenta en cada vuelta.
  assertEquals(decidir(f({}), cfg(), { accion: "entrar", por: POR_AUTO, ok: false }), null);
  // Relámpago: solo si eligió cómo entrar; tipos que no se pueden sumar, nunca.
  assertEquals(decidir(f({ tipo: "LIGHTNING" }), cfg(), null), null);
  assertEquals(decidir(f({ tipo: "LIGHTNING" }), cfg({ relampago: "minimo" }), null), "entrar");
  assertEquals(decidir(f({ tipo: "PRICE_DISCOUNT" }), cfg(), null), null);
  assertEquals(decidir(f({ fin: "2020-01-01T00:00:00Z" }), cfg(), null), null);
});

Deno.test("stockRelampago: mínimo, fijo y máximo dentro del rango y del disponible", () => {
  assertEquals(stockRelampago("minimo", null, 6, 40, 100), 6);
  assertEquals(stockRelampago("minimo", null, null, null, 100), 6);
  assertEquals(stockRelampago("fijo", 15, 6, 40, 100), 15);
  assertEquals(stockRelampago("fijo", 3, 6, 40, 100), 6);
  assertEquals(stockRelampago("fijo", 50, 6, 40, 100), 40);
  assertEquals(stockRelampago("maximo", null, 6, 40, 20), 20);
  assertEquals(stockRelampago("maximo", null, 6, null, 25), 25);
  assertEquals(rangoDeError("Stock must be greater than 5 and less than 40"), { min: 6, max: 39 });
  assertEquals(rangoDeError("otra cosa"), null);
});

Deno.test("cuerpoEntrar según el tipo", () => {
  assertEquals(cuerpoEntrar({ tipo: "DEAL", promotion_id: "P", offer_id: null }, 900, null), { promotion_type: "DEAL", promotion_id: "P", deal_price: 900, top_deal_price: 873 });
  // Caso real (11/12): 59.392,10 → 57.610 (más de 3 % abajo); nunca debajo del mínimo de la campaña.
  assertEquals(precioLealtad("DEAL", 59392.1, 12503.6), 57610);
  assertEquals(precioLealtad("DEAL", 1000, 990), 990);
  assertEquals(precioLealtad("LIGHTNING", 1000, null), null);
  assertEquals(cuerpoEntrar({ tipo: "LIGHTNING", promotion_id: null, offer_id: "O" }, 800, 6), { promotion_type: "LIGHTNING", deal_price: 800, stock: 6 });
  assertEquals(cuerpoEntrar({ tipo: "SMART", promotion_id: "P", offer_id: "O" }, 850, null), { promotion_type: "SMART", promotion_id: "P", offer_id: "O" });
});

Deno.test("leerConfig valida", () => {
  assertEquals(leerConfig({ margen_min: 12.34, auto: true, relampago: "fijo", relampago_fijo: "8" }), { ok: true, cfg: { margen_min: 12.3, auto: true, relampago: "fijo", relampago_fijo: 8 } });
  assertEquals(leerConfig({ margen_min: 95 }).ok, false);
  assertEquals(leerConfig({ margen_min: 10, relampago: "fijo" }).ok, false);
  assertEquals(leerConfig({ margen_min: 10, relampago: "raro" }).ok, false);
});

Deno.test("salir: en SMART va también el offer_id (ML: «Offer id is required»); en DEAL y relámpago, solo promotion_id", () => {
  assertEquals(consultaSalir({ tipo: "SMART", promotion_id: "P-MLA1", offer_id: "OFFER-1" }).toString(), "promotion_type=SMART&app_version=v2&promotion_id=P-MLA1&offer_id=OFFER-1");
  assertEquals(consultaSalir({ tipo: "DEAL", promotion_id: "P-MLA2", offer_id: null }).toString(), "promotion_type=DEAL&app_version=v2&promotion_id=P-MLA2");
  assertEquals(consultaSalir({ tipo: "LIGHTNING", promotion_id: "P-MLA3", offer_id: "OFFER-3" }).toString(), "promotion_type=LIGHTNING&app_version=v2&promotion_id=P-MLA3");
  assertEquals(consultaSalir({ tipo: "PRICE_DISCOUNT", promotion_id: null, offer_id: "OFFER-4" }).toString(), "promotion_type=PRICE_DISCOUNT&app_version=v2&offer_id=OFFER-4");
});
