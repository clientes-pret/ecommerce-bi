import { netoDeOrden, repartir } from "./logic.ts";

function igual(a: unknown, b: unknown) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
}

Deno.test("neto de la orden", () => {
  igual(netoDeOrden(1000, ["approved"], [{ neto: 700, monto: 1000 }]), 700);
  igual(netoDeOrden(1000, ["approved"], [{ neto: 3000, monto: 4000 }]), 750); // un pago para un carrito
  igual(netoDeOrden(1000, ["approved", "approved"], [{ neto: 400, monto: 600 }, { neto: 300, monto: 400 }]), 700); // dos pagos
  igual(netoDeOrden(1000, ["rejected", "refunded"], []), 0);
  igual(netoDeOrden(1000, ["in_mediation"], []), null);
  igual(netoDeOrden(1000, [], []), null);
});

Deno.test("reparto entre líneas", () => {
  const filas = [{ id: 1, cantidad: 1, precio_unitario: 600 }, { id: 2, cantidad: 2, precio_unitario: 100 }];
  igual(repartir(700, 1000, filas), [{ id: 1, recibido: 420 }, { id: 2, recibido: 140 }]); // el resto es de un producto ajeno
  igual(repartir(700, 0, filas)[0].recibido, null);
  igual(repartir(700, 1000, [{ id: 3, cantidad: 1, precio_unitario: null }])[0].recibido, null);
});
