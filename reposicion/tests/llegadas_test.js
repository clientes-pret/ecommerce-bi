import { llegadas } from "../dashboard/proveedores/llegadas.js";

function igual(a, b) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} != ${JSON.stringify(b)}`);
}

const linea = (item, fecha, pedida, recibida = 0, unidad = "unidades") => ({ item, fecha: `${fecha}T15:00:00Z`, pedida, recibida, unidad });
const g = (fecha, unidades, estado = "detectado") => ({ fecha, unidades, estado });

Deno.test("reparte de la línea más vieja a la más nueva y solo ingresos posteriores al pedido", () => {
  const r = llegadas([linea(2, "2026-11-20", 50), linea(1, "2026-11-01", 100)],
    [g("2026-10-30", 500), g("2026-11-10", 60), g("2026-11-25", 70), g("2026-11-26", 9, "descartado")]);
  igual([r.entro, r.porLinea.get(1), r.porLinea.get(2), r.falta], [130, 100, 30, 130]);
});

Deno.test("lo ya cargado como recibido no se vuelve a sugerir", () => {
  const r = llegadas([linea(1, "2026-11-01", 100, 60)], [g("2026-11-10", 60)]);
  igual([r.porLinea.get(1), r.falta], [60, 0]);
});

Deno.test("sin ingresos o en bultos no sugiere nada", () => {
  igual(llegadas([linea(1, "2026-11-01", 100)], []).falta, 0);
  igual(llegadas([linea(1, "2026-11-01", 5, 0, "bultos")], [g("2026-11-10", 60)]).entro, 0);
});
