import { datosAlActivar, esCodigo, estadoAlConectar, huella, nuevoCodigo, venceEl } from "./rev_invitacion.ts";

const igual = (a: unknown, b: unknown, caso = "") => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${caso}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`); };
const antes = (estado: string, aprobado_at: string | null = "2026-11-17", desactivado_at: string | null = null) => ({ estado, aprobado_at, desactivado_at });

Deno.test("una cuenta nueva o nunca aprobada queda esperando aprobación", () => {
  igual(estadoAlConectar(null, false), "pendiente", "nueva");
  igual(estadoAlConectar(antes("pendiente", null), false), "pendiente", "reconecta sin aprobar");
  igual(estadoAlConectar(antes("desconectado", null), false), "pendiente", "desconectada sin aprobar");
});

Deno.test("un desactivado no vuelve solo, tampoco si antes se desconectó", () => {
  igual(estadoAlConectar(antes("inactivo", "2026-11-17", "2026-12-01"), false), "inactivo");
  igual(estadoAlConectar(antes("desconectado", "2026-11-17", "2026-12-01"), false), "inactivo");
});

Deno.test("un aprobado que se reconecta sigue activo y las cuentas propias quedan pausadas", () => {
  igual(estadoAlConectar(antes("activo"), false), "activo");
  igual(estadoAlConectar(antes("desconectado"), false), "activo");
  igual(estadoAlConectar(antes("pausado"), false), "pausado");
  igual(estadoAlConectar(null, true), "pausado");
});

Deno.test("la primera aprobación marca desde cuándo se cuentan las ventas; reactivar no la mueve", () => {
  const primera = datosAlActivar(null, "2026-12-03T10:00:00Z");
  igual([primera.estado, primera.aprobado_at, primera.conectado_at], ["activo", "2026-12-03T10:00:00Z", "2026-12-03T10:00:00Z"]);
  const otra = datosAlActivar("2026-11-17", "2026-12-03T10:00:00Z");
  igual([otra.estado, "conectado_at" in otra, "aprobado_at" in otra], ["activo", false, false]);
});

Deno.test("códigos de invitación: largos, distintos y guardados solo como huella", async () => {
  const a = nuevoCodigo(), b = nuevoCodigo();
  igual([esCodigo(a), a !== b, esCodigo("abc"), esCodigo(a.toUpperCase())], [true, true, false, false]);
  const h = await huella(a);
  igual([h.length, h !== a, h === await huella(a)], [64, true, true]);
  igual(venceEl(Date.parse("2026-12-03T00:00:00Z")), "2026-12-10T00:00:00.000Z");
});
