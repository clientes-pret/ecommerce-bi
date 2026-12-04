// Qué entró desde que se pidió, según los ingresos detectados por las subas de stock (repo_ingresos).
// Solo SUGIERE: lo recibido lo sigue cargando el usuario. Pruebas: deno test reposicion/tests/llegadas_test.js

const diaAR = (ts) => new Date(Date.parse(ts) - 3 * 3600000).toISOString().slice(0, 10);

/**
 * Reparte los ingresos de un producto entre sus líneas pendientes en unidades, de la más vieja a la más nueva.
 * Una línea solo recibe ingresos de días posteriores a su pedido; lo ya cargado como recibido consume ingresos
 * primero (queda dentro de lo asignado), así no se sugiere dos veces.
 * Devuelve { entro, fechas, porLinea: Map(item → total que parece recibido), falta: u. que parece que llegaron de más }.
 */
export function llegadas(lineas, ingresos) {
  const propias = lineas.filter((l) => l.unidad !== "bultos")
    .map((l) => ({ item: l.item, dia: diaAR(l.fecha), pedida: l.pedida, recibida: l.recibida, asignado: 0 }))
    .sort((a, b) => a.dia.localeCompare(b.dia) || a.item - b.item);
  const desde = propias[0]?.dia;
  const lotes = desde
    ? ingresos.filter((g) => g.estado !== "descartado" && g.fecha > desde && g.unidades > 0).sort((a, b) => a.fecha.localeCompare(b.fecha))
    : [];
  for (const g of lotes) {
    let resto = g.unidades;
    for (const l of propias) {
      if (resto <= 0) break;
      if (l.dia >= g.fecha) continue;
      const toma = Math.min(resto, l.pedida - l.asignado);
      if (toma > 0) { l.asignado += toma; resto -= toma; }
    }
  }
  return {
    entro: lotes.reduce((s, g) => s + g.unidades, 0),
    fechas: lotes.map((g) => ({ fecha: g.fecha, unidades: g.unidades })),
    porLinea: new Map(propias.map((l) => [l.item, Math.max(l.asignado, l.recibida)])),
    falta: propias.reduce((s, l) => s + Math.max(0, l.asignado - l.recibida), 0),
  };
}
