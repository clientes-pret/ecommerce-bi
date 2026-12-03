// supabase/functions/rev-vincular/estado.ts
//
// Junta el resultado de cada revendedor (clave `vinculacion:<id>` de rev_sync_estado) en la fila `vinculacion`, la que
// leen las pantallas. La fecha es la del revendedor MÁS ATRASADO y, si alguno dejó de terminar, el resultado es
// "con_fallas": una función cortada no llega a guardar nada, y así igual se ve en "Estado del sistema".

export const PREFIJO = "vinculacion:";
export const ATRASO_MAXIMO_MIN = 150; // corre cada hora

export interface FilaEstado {
  clave: string;
  ultimo_at: string;
  resultado: string | null;
  detalle: Record<string, unknown> | null;
}

export function resumirVinculacion(
  revs: Array<{ id: number; nickname: string | null }>,
  filas: FilaEstado[],
  ahora: Date,
  anterior: string | null,
) {
  const porClave = new Map(filas.map((f) => [f.clave, f]));
  const fechas: string[] = [];
  let catalogo = 0;
  let segundos = 0;
  const resultados = revs.map((r): Record<string, unknown> => {
    const f = porClave.get(`${PREFIJO}${r.id}`);
    if (!f) return { revendedor: r.nickname, ok: false, motivo: "todavía no terminó ninguna corrida" };
    fechas.push(f.ultimo_at);
    const d = f.detalle ?? {};
    catalogo = Math.max(catalogo, Number(d.catalogo ?? 0));
    segundos = Math.max(segundos, Number(d.segundos ?? 0));
    const min = (ahora.getTime() - Date.parse(f.ultimo_at)) / 60000;
    if (min > ATRASO_MAXIMO_MIN) return { revendedor: r.nickname, ok: false, motivo: `no termina una corrida hace ${Math.floor(min / 60)} horas` };
    return (d.resultado ?? { revendedor: r.nickname, ok: false, motivo: "sin detalle" }) as Record<string, unknown>;
  });
  const fallas = resultados.filter((r) => !r.ok).length;
  fechas.sort((a, b) => Date.parse(a) - Date.parse(b));
  return {
    clave: "vinculacion",
    ultimo_at: fechas[0] ?? anterior ?? ahora.toISOString(),
    resultado: fallas ? "con_fallas" : "ok",
    detalle: { catalogo, revendedores: revs.length, fallas, segundos, resultados },
  };
}
