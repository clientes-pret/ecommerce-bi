// supabase/functions/rev-vincular/lectura.ts
//
// Lectura del detalle de las publicaciones de un revendedor, sin dependencias de red (se le pasa cómo pedir y cómo esperar).
// Desde el 22/12/2026 la consulta vieja de a varias (`/items?ids=`) contesta 410: va por `/items/bulk?ids=`, que devuelve
// `status_code` en vez de `code` y, si se eligen campos, los pide con el prefijo `body.`.
// ML permite pedir de a 20, pero desde los servidores de Supabase suele rechazarlo (403) y hay que pedirlas de a una.
// De a una y en fila, una cuenta de 1.000 publicaciones tardaba más de 4 minutos y la función se cortaba antes de guardar
// nada (del 1/12 al 3/12/2026 no se guardó ninguna vinculación): por eso se piden varias a la vez.

import type { ItemML } from "./logic.ts";

export const POR_LOTE = 20;
export const EN_PARALELO = 3;
export const PAUSA_MS = 100; // por cada lectura en paralelo: en total unas 18 por segundo y por revendedor
const RECHAZOS_SEGUIDOS = 3; // tras tantos lotes rechazados seguidos, el resto se pide directo de a una
const ESPERA_SATURADO_MS = 5000;

export interface Pedidos {
  get: <T>(ruta: string) => Promise<{ status: number; body: T | null }>;
  dormir: (ms: number) => Promise<unknown>;
  ahora?: () => number;
}

interface RespuestaLote {
  status_code?: number;
  code?: number;
  body?: ItemML | null;
}

export const rutaLote = (ids: string[], atributos: string) =>
  `/items/bulk?ids=${ids.join(",")}&attributes=${["status_code", ...atributos.split(",").map((a) => `body.${a}`)].join(",")}`;

export async function leerDetalles(ids: string[], atributos: string, p: Pedidos, limite = Infinity): Promise<ItemML[]> {
  const ahora = p.ahora ?? Date.now;
  const leidas = new Map<string, ItemML>();
  const deAUna: string[] = [];
  let rechazos = 0;

  const controlarTiempo = () => {
    if (ahora() > limite) throw new Error(`no entran en una corrida: ${leidas.size} de ${ids.length} publicaciones leídas`);
  };

  for (let i = 0; i < ids.length; i += POR_LOTE) {
    const lote = ids.slice(i, i + POR_LOTE);
    if (rechazos >= RECHAZOS_SEGUIDOS) {
      deAUna.push(...lote);
      continue;
    }
    controlarTiempo();
    const r = await p.get<RespuestaLote[]>(rutaLote(lote, atributos));
    if (r.body) {
      rechazos = 0;
      for (const x of r.body) if ((x.status_code ?? x.code ?? 200) === 200 && x.body?.id) leidas.set(x.body.id, x.body);
      await p.dormir(300);
    } else if (r.status === 403) {
      rechazos++;
      deAUna.push(...lote);
    } else {
      throw new Error(`ML detalle de publicaciones -> HTTP ${r.status}`);
    }
  }

  let siguiente = 0;
  let fallo: unknown = null; // si una lectura falla, las demás paran
  const lector = async () => {
    while (!fallo && siguiente < deAUna.length) {
      const id = deAUna[siguiente++];
      try {
        controlarTiempo();
        const ruta = `/items/${id}?attributes=${atributos}`;
        let u = await p.get<ItemML>(ruta);
        if (!u.body && (u.status === 0 || u.status === 429)) {
          await p.dormir(ESPERA_SATURADO_MS);
          u = await p.get<ItemML>(ruta);
        }
        if (!u.body) throw new Error(`ML detalle de publicación ${id} -> HTTP ${u.status}`);
        leidas.set(id, u.body);
        await p.dormir(PAUSA_MS);
      } catch (e) {
        fallo ??= e;
      }
    }
  };
  await Promise.all(Array.from({ length: EN_PARALELO }, lector));
  if (fallo) throw fallo;

  return ids.flatMap((id) => leidas.get(id) ?? []);
}
