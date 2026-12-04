import { claveValida, diasValidos, hastaFecha, ultimas } from "./hoy.ts";

function igual(a: unknown, b: unknown) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} != ${JSON.stringify(b)}`);
}

Deno.test("queda la última respuesta de cada proveedor y SKU", () => {
  const r = (proveedor: string, sku: string, creado_at: string) =>
    ({ proveedor, sku, creado_at, unidad: "unidades", cantidad: 1, fecha_entrega: null, no_entrega: false });
  const u = ultimas([r("A", "1", "2026-12-02"), r("A", "1", "2026-12-03"), r("B", "1", "2026-12-01"), r("A", "1", "2026-12-01")]);
  igual(u.map((x) => `${x.proveedor}:${x.creado_at}`).sort(), ["A:2026-12-03", "B:2026-12-01"]);
});

Deno.test("límites de demora, posponer y claves", () => {
  igual([diasValidos(15), diasValidos("20"), diasValidos(0), diasValidos(1.5), diasValidos(181)], [15, 20, null, null, null]);
  igual([hastaFecha("2026-12-30", 7), hastaFecha("2026-12-30", 0), hastaFecha("2026-12-30", 91)], ["2027-01-06", null, null]);
  igual([claveValida("pedir|ABC"), claveValida("otra|ABC"), claveValida("pedir|"), claveValida(3)], ["pedir|ABC", null, null, null]);
});
