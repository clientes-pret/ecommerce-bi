// Reglas sin red del reajuste automático (pruebas: reposicion/tests/mkt_precio_auto_test.ts).

// Se corre cuando el número de día (UTC) es múltiplo de `cada`: así no hace falta guardar cuándo fue la última vez.
export const tocaHoy = (ahora: Date, cada: number) => Math.floor(ahora.getTime() / 86400e3) % cada === 0;

// Si los datos están incompletos, el semáforo miente (sin visitas todo parece «Dormida» y bajarían los precios).
export function frenoDeDatos(d: { hoy: string; visitas: { fecha: string; visitas: number }[]; actualizado: (string | null)[]; ahora: number }): string | null {
  const porDia = new Map<string, number>();
  for (const v of d.visitas) porDia.set(v.fecha, (porDia.get(v.fecha) || 0) + Number(v.visitas));
  const dias = Array.from({ length: 7 }, (_, i) => new Date(Date.parse(d.hoy) - (i + 1) * 86400e3).toISOString().slice(0, 10));
  const totales = dias.map((f) => porDia.get(f) || 0);
  const promedio = totales.reduce((a, b) => a + b, 0) / 7;
  if (totales.some((t) => t <= promedio * 0.25)) return "faltan visitas en alguno de los últimos 7 días (revisar el permiso de Google Analytics).";
  const ultima = Math.max(0, ...d.actualizado.map((a) => (a ? Date.parse(a) : 0)));
  if (d.ahora - ultima > 30 * 3600e3) return "los datos de productos no se actualizan hace más de un día.";
  return null;
}
