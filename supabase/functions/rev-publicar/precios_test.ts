import { assert, assertEquals } from "jsr:@std/assert@1";
import { type BuscarCargo, convieneBajar, cuenta, type Datos, dimensiones, leerCambios, medidasNumeros, motivoNoAplicar, opciones, estimarEnvio, pesoFacturableG, precioParaGanancia, sinPrecioDePret, vistaPermitida, cotizarColores, cargoPorCuotas, campanaCuotas, envioDePublicacion, envioSegunPrecio } from "./precios.ts";

// Cargos como los medidos el 1/12/2026 en manteles: Clásica 14,5 % + fijo por escalón; sin fijo desde $33.000.
const cargos: BuscarCargo = (p) => {
  const fijo = p >= 33000 ? 0 : p >= 25000 ? 3320 : p >= 15000 ? 2740 : 1330;
  return Promise.resolve({ pct: 14.5, fijo, total: Math.round((p * 0.145 + fijo) * 100) / 100 });
};
const d = (costo: number, envio: number | null = 11790): Datos => ({ costo, impuestosPct: 5, envio });
const gana = async (p: number, x: Datos) => (await cuenta(p, x, cargos))!.queda / p;

Deno.test("cuenta: cargo real, impuestos y envío solo desde $33.000", async () => {
  assertEquals(await cuenta(20000, d(10000), cargos), { precio: 20000, cargo: 5640, envio: 0, impuestos: 1000, costo: 10000, queda: 3360, quedaPct: 16.8 });
  assertEquals((await cuenta(40000, d(10000), cargos))!.envio, 11790);
  assertEquals(await cuenta(40000, d(10000, null), cargos), null); // paga envío y no se sabe cuánto
  assert(await cuenta(20000, d(10000, null), cargos));
});

Deno.test("precio para ganar 10 %: debajo de $33.000 cuando se puede", async () => {
  const x = d(16056);
  const p = (await precioParaGanancia(10, x, cargos))!;
  assert(p < 33000 && (await gana(p, x)) >= 0.0999, String(p));
  assert((await gana(p - 200, x)) < 0.1, "no tiene que sobrar");
});

Deno.test("precio para ganar 10 %: si no se llega sin envío, lo suma", async () => {
  const x = d(25000);
  const p = (await precioParaGanancia(10, x, cargos))!;
  assert(p >= 33000 && (await cuenta(p, x, cargos))!.envio === 11790 && (await gana(p, x)) >= 0.0999, String(p));
  assertEquals(await precioParaGanancia(10, d(25000, null), cargos), null);
});

Deno.test("precio para ganar 10 %: escalones del cargo fijo, nunca queda corto", async () => {
  for (let costo = 500; costo <= 60000; costo += 377) {
    const x = d(costo, 9000);
    const p = await precioParaGanancia(10, x, cargos);
    assert(p != null, `sin precio para costo ${costo}`);
    assert((await gana(p!, x)) >= 0.0999, `costo ${costo} → ${p}`);
  }
  assertEquals(await precioParaGanancia(90, d(1000), cargos), null);
});

Deno.test("bajar de $33.000: se ofrece solo si deja más", async () => {
  const b = await convieneBajar(34432, d(20659), cargos);
  assert(b && b.precio === 32999 && b.envio === 0 && b.queda > 0);
  assertEquals(await convieneBajar(90000, d(20000), cargos), null); // muy arriba: bajar deja menos
  assertEquals(await convieneBajar(20000, d(10000), cargos), null);
});

Deno.test("opciones de corrección: ganancia, bajar de $33.000 y precio de Pret", async () => {
  const o = await opciones(34432, true, 31981, 10, d(20659), cargos);
  assertEquals(o.map((x) => x.clave), ["ganancia", "bajo33", "pret"]);
  assertEquals(o[2].precio, 31981);
  assertEquals((await opciones(10000, false, null, 10, d(5000), cargos)).map((x) => x.clave), ["ganancia"]);
});

Deno.test("medidas del paquete para calcular el envío", () => {
  const a = (h: string, w: string) => [{ id: "SELLER_PACKAGE_HEIGHT", value_name: h }, { id: "SELLER_PACKAGE_WIDTH", value_name: "15 cm" }, { id: "SELLER_PACKAGE_LENGTH", value_name: "12 cm" }, { id: "SELLER_PACKAGE_WEIGHT", value_name: w }];
  assertEquals(dimensiones(a("36 cm", "750 g")), "36x15x12,750");
  assertEquals(dimensiones(a("36,4 cm", "1.5 kg")), "36x15x12,1500");
  assertEquals(dimensiones(a("", "750 g")), null);
  assertEquals(dimensiones(undefined), null);
});

Deno.test("cambios de precio: se controla lo que llega y contra lo que hay hoy en Mercado Libre", () => {
  const c = { revendedor_id: 4, ml_item_id: "MLA1234567890", precio_actual: 1000, precio_nuevo: 1500.4 };
  const r = leerCambios([c]);
  assert(r.ok && r.cambios[0].precio_nuevo === 1500);
  for (const malo of [[], [c, c], [{ ...c, ml_item_id: "x/../y" }], [{ ...c, precio_nuevo: 0 }], Array.from({ length: 21 }, (_, i) => ({ ...c, ml_item_id: `MLA10000000${i}` }))]) assert(!leerCambios(malo).ok);
  assertEquals(motivoNoAplicar(c, { status: "active", price: 1000 }, null), null);
  assert(motivoNoAplicar(c, { status: "closed", price: 1000 }, null));
  assert(motivoNoAplicar(c, { status: "active", price: 1200 }, null));
  assert(motivoNoAplicar(c, { status: "active", price: 1000 }, 2000));
  assert(motivoNoAplicar({ ...c, precio_nuevo: 15000 }, { status: "active", price: 1000 }, null));
});

Deno.test("medidas del paquete como números", () => {
  const a = [{ id: "SELLER_PACKAGE_HEIGHT", value_name: "66 cm" }, { id: "SELLER_PACKAGE_WIDTH", value_name: "48 cm" }, { id: "SELLER_PACKAGE_LENGTH", value_name: "28 cm" }, { id: "SELLER_PACKAGE_WEIGHT", value_name: "1250 g" }];
  assertEquals(medidasNumeros(a), { alto: 66, ancho: 48, largo: 28, peso_g: 1250 });
  assertEquals(medidasNumeros(a.slice(0, 3)), null);
});

Deno.test("la pestaña «debajo de Pret» es solo del administrador", () => {
  assertEquals(vistaPermitida(true, "bajo"), "bajo");
  assertEquals(vistaPermitida(false, "bajo"), null);
  assertEquals(vistaPermitida(false, "pierde"), "pierde");
  assertEquals(vistaPermitida(false, undefined), "pierde");
  assertEquals(vistaPermitida(true, undefined), "pierde");
});

Deno.test("el revendedor no recibe los precios de Pret ni la opción de igualarlos", () => {
  const f = { ml_item_id: "MLA1", precio: 100, pret: 300, pret_final: 250, opciones: [{ clave: "ganancia", precio: 200 }, { clave: "pret", precio: 250 }, { clave: "bajo33", precio: 32999 }] };
  const r = sinPrecioDePret(f);
  assertEquals(r.pret, null);
  assertEquals(r.pret_final, null);
  assertEquals(r.opciones.map((o) => o.clave), ["ganancia", "bajo33"]);
  assertEquals(r.precio, 100);
  assertEquals(f.opciones.length, 3); // no toca el original
  assertEquals(sinPrecioDePret({ opciones: null as unknown as [] }).opciones, []);
});

Deno.test("peso facturable: el mayor entre el real y el volumétrico", () => {
  assertEquals(pesoFacturableG("66x48x28,1250"), 22176);   // 88.704 cm³ → 22,2 kg volumétricos
  assertEquals(pesoFacturableG("10x10x10,1500"), 1500);    // pesa más de lo que ocupa
  assertEquals(pesoFacturableG(null), null);
});

Deno.test("envío estimado: cuartil alto de paquetes de peso parecido; sin parecidos no se inventa", () => {
  const m = [9000, 9500, 10000, 10500, 11000, 11500, 12000].map((envio, i) => ({ g: 2000 + i * 20, envio }));
  assertEquals(estimarEnvio(2050, m), 11500);
  assertEquals(estimarEnvio(2050, [...m, { g: 30000, envio: 90000 }]), 11500);   // los de peso muy distinto no cuentan
  assertEquals(estimarEnvio(2050, m.slice(0, 4)), null);                          // muy pocos parecidos
  assertEquals(estimarEnvio(9000, m), null);
  assertEquals(estimarEnvio(null, m), null);
});

Deno.test("publicar: cada color se calcula con su costo; uno más caro no sube a los demás (2/12/2026)", async () => {
  const cargos = (p: number) => Promise.resolve({ pct: 14.5, fijo: 0, total: Math.round(p * 14.5) / 100 });
  let pedidosDeEnvio = 0;
  const envio = () => { pedidosDeEnvio++; return Promise.resolve({ costo: 9790, estimado: false }); };
  const dims = "40x40x10,1500";
  const q = await cotizarColores([{ sku: "A", costo: 25445, dims }, { sku: "B", costo: 43974, dims }, { sku: "C", costo: 25445, dims }, { sku: "D", costo: 0, dims }, { sku: "E", costo: 25445, dims: null }],
    10, 5, () => 0, envio, cargos);
  assertEquals(q.A.sugerido, 49979);
  assertEquals(q.C.sugerido, q.A.sugerido);
  assert(q.B.sugerido! > 76000);
  assertEquals(q.A.cuenta!.costo, 25445);
  assertEquals(q.D.sugerido, null);
  assertEquals(q.D.costo, null);
  assert(q.E.sin_medidas);
  assertEquals(pedidosDeEnvio, 2); // mismo paquete: una vez por tramo de precio, no por color
  const aMano = await cotizarColores([{ sku: "A", costo: 25445, dims }, { sku: "B", costo: 43974, dims }], 10, 5, (s) => s === "B" ? 90000 : 0, envio, cargos);
  assertEquals(aMano.A.cuenta!.precio, 49979);
  assertEquals(aMano.B.cuenta!.precio, 90000);
});

Deno.test("cuotas separadas de la comisión (2/12/2026): sábana a $38.920 Premium", async () => {
  assertEquals(cargoPorCuotas(38920, { meli_percentage_fee: 14.5, financing_add_on_fee: 12.9 }), 5020.68);
  assertEquals(cargoPorCuotas(38920, { meli_percentage_fee: 14.5 }), 0);   // Clásica
  assertEquals(cargoPorCuotas(38920, {}), undefined);                      // sin detalle: se muestra el total
  const premium: BuscarCargo = () => Promise.resolve({ pct: 27.4, fijo: 0, total: 10664.08, cuotas: 5020.68 });
  const c = (await cuenta(38920, { costo: 21375, impuestosPct: 0, envio: 8890 }, premium))!;
  assertEquals([c.cargo, c.cuotas, c.fijo, c.queda], [10664.08, 5020.68, 0, -2009.08]);
});

Deno.test("envío según el precio: el precio sugerido cuenta el salto desde $50.000 (2/12/2026)", async () => {
  // La sábana del ejemplo: 3.. $8.890 hasta $49.999 y $9.590 de $50.000 para arriba; Premium 27,4 %.
  const premium: BuscarCargo = (p) => Promise.resolve({ pct: 27.4, fijo: 0, total: Math.round(p * 27.4) / 100 });
  const paquete = (p: number) => Promise.resolve(p >= 50000 ? 9590 : 8890);
  const x: Datos = { costo: 24000, impuestosPct: 0, envio: 8890, envioA: envioDePublicacion(8890, 38920, paquete) };
  const p = (await precioParaGanancia(10, x, premium))!;
  const c = (await cuenta(p, x, premium))!;
  assert(p >= 50000);
  assertEquals(c.envio, 9590);
  assert(c.queda >= p * 0.10 - 0.5);
  assertEquals((await cuenta(49999, x, premium))!.envio, 8890);
  // La diferencia se aplica sobre lo que ML mide para la publicación; sin dato, queda el de hoy.
  assertEquals(await envioDePublicacion(9000, 38920, paquete)(60000), 9700);
  assertEquals(await envioDePublicacion(9590, 57920, paquete)(45000), 8890);
  assertEquals(await envioDePublicacion(9000, 38920, () => Promise.resolve(null))(60000), 9000);
});

Deno.test("envío según el precio: cada tramo se pregunta una sola vez", async () => {
  const pedidos: number[] = [];
  const f = envioSegunPrecio((p) => { pedidos.push(p); return Promise.resolve(p); });
  await f(1000); await f(33000); await f(33400); await f(49999); await f(50000); await f(50100);
  assertEquals(pedidos, [33000, 50000]); // abajo de $50.000 y desde $50.000
});

Deno.test("campaña de cuotas según el tipo y las etiquetas de la publicación", () => {
  assertEquals(campanaCuotas("gold_pro", ["good_quality_picture", "3x_campaign"]), "3x_campaign");
  assertEquals(campanaCuotas("gold_pro", ["good_quality_picture"]), null);
  assertEquals(campanaCuotas("gold_special", ["3x_campaign", "pcj-co-funded"]), "pcj-co-funded");
  assertEquals(campanaCuotas("gold_special", undefined), null);
});

import { alcanzaConVerificar, huellaAnalisis, RECALCULO_COMPLETO_HORAS } from "./precios.ts";

const entradas = { skus: ["B", "A"], precio: 40000, precioLista: 45000, tipo: "gold_special", categoria: "MLA1", envioGratis: true, campana: null,
  dims: "10x20x30,1000", pretLista: 50000, pretFinal: 47000, costo: 20000, impuestosPct: 0, ganancia: 10, version: 2 };

Deno.test("huella: no depende del orden de los SKU y cambia si cambia el precio, Pret o el costo", () => {
  const h = huellaAnalisis(entradas);
  assertEquals(huellaAnalisis({ ...entradas, skus: ["A", "B"] }), h);
  for (const cambio of [{ precio: 39000 }, { pretFinal: 46000 }, { costo: 21000 }, { envioGratis: false }, { campana: "3x_campaign" }, { dims: null }]) {
    assert(huellaAnalisis({ ...entradas, ...cambio }) !== h, JSON.stringify(cambio));
  }
});

Deno.test("alcanzaConVerificar: misma huella y cálculo completo reciente; si no, se recalcula", () => {
  const h = huellaAnalisis(entradas), ahora = Date.parse("2026-12-10T12:00:00Z");
  const hace = (horas: number) => new Date(ahora - horas * 3600_000).toISOString();
  assert(alcanzaConVerificar({ huella: h, completo_at: hace(3), version: 2 }, h, 2, ahora));
  assert(!alcanzaConVerificar({ huella: h, completo_at: hace(RECALCULO_COMPLETO_HORAS + 1), version: 2 }, h, 2, ahora));
  assert(!alcanzaConVerificar({ huella: "otra", completo_at: hace(3), version: 2 }, h, 2, ahora));
  assert(!alcanzaConVerificar({ huella: h, completo_at: hace(3), version: 1 }, h, 2, ahora));
  assert(!alcanzaConVerificar({ huella: h, completo_at: null, version: 2 }, h, 2, ahora));
  assert(!alcanzaConVerificar(null, h, 2, ahora));
});

Deno.test("opciones con márgenes extra (sección «Márgenes»): un precio por margen, cada uno deja ese margen", async () => {
  const o = await opciones(20000, false, null, 10, d(10000), cargos, [20, 30]);
  assertEquals(o.map((x) => x.clave).filter((c) => c.startsWith("margen")), ["margen20", "margen30"]);
  for (const [c, m] of [["margen20", 20], ["margen30", 30]] as const) {
    const x = o.find((y) => y.clave === c)!;
    assert(x.queda / x.precio >= m / 100 - 0.001 && x.queda / x.precio < m / 100 + 0.02, `${c}: ${x.quedaPct}`);
  }
  assertEquals((await opciones(20000, false, null, 10, d(10000), cargos)).some((x) => x.clave.startsWith("margen")), false);
  assertEquals(vistaPermitida(false, "margen"), "margen");
  assertEquals(vistaPermitida(true, "margen"), "margen");
});

import { puedeVerMargenes } from "./precios.ts";
Deno.test("«Márgenes» en prueba: el administrador, Florinda (4), Casapinar (7) y Pinarhome (14) sí; los demás no", () => {
  assert(puedeVerMargenes(true, null));
  assert(puedeVerMargenes(false, 4));
  assert(puedeVerMargenes(false, 7));
  assert(puedeVerMargenes(false, 14));
  assert(!puedeVerMargenes(false, 15));
  assert(!puedeVerMargenes(false, null));
});

// ── Envío que se duplica de golpe (16/12/2026, caso real Florinda 15/12: $ 9.590 → $ 19.180 por 3 horas) ──
import { decidirEnvio, envioSospechoso, ENVIO_CONFIRMAR_HORAS } from "./precios.ts";

Deno.test("envío: el doble para el mismo paquete es sospechoso; subas chicas o paquete distinto, no", () => {
  assert(envioSospechoso(19180, 9590, 2240, 2240));
  assert(envioSospechoso(26180, 13090, null, 5655));
  assert(!envioSospechoso(10290, 9590, 2240, 2240));          // suba normal de tarifa
  assert(!envioSospechoso(9590, 19180, 2240, 2240));          // bajar nunca es sospechoso
  assert(!envioSospechoso(19180, 9590, 4500, 2240));          // cambió el paquete
  assert(!envioSospechoso(19180, null, 2240, 2240));          // primera vez
});

Deno.test("envío: se usa el anterior hasta que el valor nuevo se repite pasadas las horas de confirmación", () => {
  const t0 = Date.parse("2026-12-15T16:30:00Z");
  const a = decidirEnvio({ nuevo: 19180, anterior: 9590, gNuevo: 2240, gAnterior: 2240, ahora: t0 });
  assertEquals(a.envio, 9590);
  assertEquals(a.duda, { valor: 19180, desde: new Date(t0).toISOString() });
  // Una hora después sigue igual: todavía en duda, conserva desde cuándo.
  const b = decidirEnvio({ nuevo: 19180, anterior: 9590, gNuevo: 2240, gAnterior: 2240, dudaPrevia: a.duda, ahora: t0 + 3600_000 });
  assertEquals(b, { envio: 9590, duda: a.duda });
  // Pasadas las horas de confirmación, el cambio se toma como real.
  const c = decidirEnvio({ nuevo: 19180, anterior: 9590, gNuevo: 2240, gAnterior: 2240, dudaPrevia: a.duda, ahora: t0 + ENVIO_CONFIRMAR_HORAS * 3600_000 });
  assertEquals(c, { envio: 19180, duda: null });
  // ML volvió a lo normal: la duda se borra.
  assertEquals(decidirEnvio({ nuevo: 9590, anterior: 9590, dudaPrevia: a.duda, ahora: t0 + 3600_000 }), { envio: 9590, duda: null });
  // Otro valor distinto al que estaba en duda: empieza a contar de nuevo.
  const d = decidirEnvio({ nuevo: 25000, anterior: 9590, dudaPrevia: a.duda, ahora: t0 + 4 * 3600_000 });
  assertEquals(d.envio, 9590);
  assertEquals(d.duda!.valor, 25000);
});
