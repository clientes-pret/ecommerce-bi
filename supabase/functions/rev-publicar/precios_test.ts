import { assert, assertEquals } from "jsr:@std/assert@1";
import { type BuscarCargo, convieneBajar, cuenta, type Datos, dimensiones, leerCambios, medidasNumeros, motivoNoAplicar, opciones, estimarEnvio, pesoFacturableG, precioParaGanancia, sinPrecioDePret, vistaPermitida, cotizarColores } from "./precios.ts";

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
  assertEquals(pedidosDeEnvio, 1); // mismo paquete: se pregunta una sola vez
  const aMano = await cotizarColores([{ sku: "A", costo: 25445, dims }, { sku: "B", costo: 43974, dims }], 10, 5, (s) => s === "B" ? 90000 : 0, envio, cargos);
  assertEquals(aMano.A.cuenta!.precio, 49979);
  assertEquals(aMano.B.cuenta!.precio, 90000);
});
