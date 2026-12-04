import { bloqueDisparo, bloqueMover, bloquePedir, bloqueProveedores, lineasAbiertas, vigentes } from "../dashboard/hoy-calc.js";

function igual(a, b) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} != ${JSON.stringify(b)}`);
}

const hoy = "2026-12-04";
const prod = (sku, o = {}) => ({
  sku, nombre: sku, proveedor: "Guiwi", fecha_corrida: "2026-12-04T10:00:00Z", coverage_days_usado: 30,
  stock_deposito_hoy: 0, vel_diaria_deposito: 1, vendido_deposito: 60, a_reponer_deposito: 30,
  stock_full_pret_hoy: 0, vel_diaria_full_pret: 0, vendido_full_pret: 0, a_reponer_full_pret: 0, revenue_60d: 1000, ...o,
});
const base = { hoy, plazos: [], pospuestos: [], respuestas: [] };
const pedido = (id, sku, fecha, o = {}) => ({ id, proveedor: "Guiwi", estado: "enviado", creado_at: `${fecha}T15:00:00Z`, items: [{ id: id * 10, sku, destino: "deposito", cantidad_pedida: 20, cantidad_recibida: 5 }], ...o });

Deno.test("pedir: urgencia según la demora, sin lo ya pedido ni lo pospuesto", () => {
  const prods = vigentes([
    prod("AGOTADO"),
    prod("JUSTO", { stock_deposito_hoy: 10 }),                 // 10 días < 15 de demora
    prod("SEMANA", { stock_deposito_hoy: 20 }),                // 20 días: pedir antes del 9/12
    prod("LEJOS", { stock_deposito_hoy: 40 }),
    prod("PEDIDO"),
    prod("PAUSADO"),
    prod("POCO", { vel_diaria_deposito: 0.05, a_reponer_deposito: 2 }),
    prod("VIEJO", { fecha_corrida: "2026-11-01T10:00:00Z" }),
    prod("INVIERNO", { fuera_de_temporada: true }),
  ], hoy);
  const r = bloquePedir(prods, lineasAbiertas([pedido(1, "PEDIDO", "2026-12-01")]), { ...base, pospuestos: [{ clave: "pedir|PAUSADO" }] });
  igual(r.grupos[0].items.map((i) => `${i.sku}:${i.urgencia}`).sort(), ["AGOTADO:agotado", "JUSTO:ya", "SEMANA:semana"]);
  igual(r.pocos, 1);
  const solo = bloquePedir(vigentes([prod("SEMANA", { stock_deposito_hoy: 20 })], hoy), [], base);
  igual(solo.grupos[0].antesDe, "2026-12-09");
  const lento = bloquePedir(vigentes([prod("SEMANA", { stock_deposito_hoy: 20 })], hoy), [], { ...base, plazos: [{ proveedor: "Guiwi", dias: 30 }] });
  igual(lento.grupos[0].items[0].urgencia, "ya");
});

Deno.test("lo de Full que sobra en depósito se mueve, no se compra", () => {
  const p = prod("X", { stock_deposito_hoy: 100, vel_diaria_deposito: 1, a_reponer_deposito: 0, vel_diaria_full_pret: 2, vendido_full_pret: 120, a_reponer_full_pret: 60 });
  const prods = vigentes([p], hoy);
  igual(bloquePedir(prods, [], base).grupos.length, 0);
  const m = bloqueMover(prods, base);
  igual([m.items[0].enviar, m.items[0].quedaDep], [60, 40]);
});

Deno.test("mover: nunca más que el depósito y el envío corta en 1000", () => {
  const f = (sku, n, vend) => prod(sku, { stock_deposito_hoy: n, vel_diaria_full_pret: 5, vendido_full_pret: vend, a_reponer_full_pret: 900 });
  const m = bloqueMover(vigentes([f("B", 700, 100), f("A", 800, 200), f("SINDEP", 0, 500)], hoy), base);
  igual(m.items.map((i) => [i.sku, i.enviar, i.enEnvio]), [["A", 800, 800], ["B", 700, 200]]);
});

Deno.test("proveedores: atrasados, prometidos, incumplidos y 'no tengo'", () => {
  const pedidos = [
    pedido(1, "VIEJO", "2026-11-01"), pedido(2, "NUEVO", "2026-12-01"), pedido(3, "PROMETE", "2026-11-01"),
    pedido(4, "NOCUMPLE", "2026-11-28"), pedido(5, "NOTIENE", "2026-11-28"), pedido(6, "VIEJARESP", "2026-12-02"),
    pedido(7, "CANCEL", "2026-11-01", { estado: "cancelado" }),
  ];
  const r = (sku, o) => ({ proveedor: "Guiwi", sku, creado_at: "2026-11-29T12:00:00Z", no_entrega: false, fecha_entrega: null, ...o });
  const s = bloqueProveedores(vigentes([prod("VIEJO")], hoy), lineasAbiertas(pedidos), { ...base,
    respuestas: [r("PROMETE", { fecha_entrega: "2026-12-10" }), r("NOCUMPLE", { fecha_entrega: "2026-12-01" }), r("NOTIENE", { no_entrega: true }), r("VIEJARESP", { no_entrega: true })] });
  igual(s.contestaron.map((c) => `${c.sku}:${c.tipo}`), ["NOTIENE:no_tiene", "PROMETE:fecha"]);
  igual(s.reclamar[0].items.map((i) => i.sku), ["VIEJO", "NOCUMPLE"]);
  igual([s.reclamar[0].urgentes.length, s.reclamar[0].ocs.length, s.reclamar[0].ocs[0].unidades], [1, 2, 15]);
});

Deno.test("se disparó: el doble que antes y poco stock", () => {
  const prods = vigentes([prod("PLAYA", { stock_deposito_hoy: 50 }), prod("IGUAL", { stock_deposito_hoy: 5 }), prod("SOBRA", { stock_deposito_hoy: 900 })], hoy);
  const d = bloqueDisparo(prods, [], [{ sku: "PLAYA", u7: 70, u28: 40 }, { sku: "IGUAL", u7: 20, u28: 70 }, { sku: "SOBRA", u7: 70, u28: 0 }], base);
  igual(d.items.map((i) => [i.sku, i.alcanza]), [["PLAYA", 5]]);
  igual(d.conStock, 1);
});

Deno.test("un Full vacío con depósito sobrado no apura al proveedor", () => {
  const p = prod("F", { stock_deposito_hoy: 200, vel_diaria_deposito: 1, a_reponer_deposito: 0, vel_diaria_full_pret: 2, a_reponer_full_pret: 60 });
  const s = bloqueProveedores(vigentes([p], hoy), lineasAbiertas([pedido(1, "F", "2026-11-01")]), base);
  igual([s.reclamar[0].urgentes.length, s.reclamar[0].items[0].donde], [0, "Depósito"]);
});
