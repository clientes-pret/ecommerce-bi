// «Entregas del día» de los revendedores en Sistema mixto (3/12/2026): qué paquetes hay que entregarles. Sin red.
// Tests: deno test supabase/functions/rev-publicar/entregas_test.ts

import { fueDespachada } from "../rev-ordenes/logic.ts";

export interface FilaEntrega {
  revendedor_id: number; ml_order_id: number; sku: string; ml_item_id: string | null; cantidad: number; estado: string;
  creado_at: string; entregado_at: string | null; entregado_por: string | null; devolver_auto_at: string | null;
  recibido_estado: string | null; recibido_por: string | null;
}
export interface EnVivo {
  orden: { status?: string | null; pack_id?: number | null; comprador?: string | null } | null;
  envio: { status?: string | null; substatus?: string | null; logistic_type?: string | null; tracking?: string | null } | null;
  envio_leido: boolean; // false = la venta tiene envío pero no se pudo leer
}

/** pendiente = hay que entregárselo · entregado = ya se lo marcaron · salio = ML dice que ya se despachó y nadie lo marcó ·
 *  full = lo despacha Mercado Libre desde su depósito · cancelada = no entregar (o, si ya se entregó, que lo devuelva). */
export type Clase = "pendiente" | "entregado" | "salio" | "full" | "cancelada";

export function claseEntrega(f: Pick<FilaEntrega, "estado" | "entregado_at">, v: EnVivo | null): Clase {
  if (f.entregado_at) return "entregado";
  if (f.estado === "cancelada" || v?.orden?.status === "cancelled" || v?.envio?.status === "cancelled") return "cancelada";
  if (v?.envio?.logistic_type === "fulfillment") return "full";
  return fueDespachada(v?.envio) === true ? "salio" : "pendiente";
}

export interface Paquete {
  clave: string; revendedor_id: number; numero: string; ml_order_ids: number[]; fecha: string; clase: Clase;
  comprador: string | null; en_vivo: boolean; envio: EnVivo["envio"]; cancelada: boolean; sin_stock: boolean;
  entregado_at: string | null; entregado_por: string | null; devolver_auto_at: string | null;
  recibido_estado: string | null; recibido_por: string | null;
  lineas: { sku: string; ml_item_id: string | null; cantidad: number }[];
}

/** Un paquete por carrito de ML (varias órdenes con el mismo envío) y situación. Los más viejos primero. */
export function armarPaquetes(filas: FilaEntrega[], vivo: Map<number, EnVivo>): Paquete[] {
  const out = new Map<string, Paquete>();
  for (const f of [...filas].sort((a, b) => a.creado_at.localeCompare(b.creado_at) || a.ml_order_id - b.ml_order_id)) {
    const v = vivo.get(f.ml_order_id) ?? null;
    const clase = claseEntrega(f, v);
    const numero = String(v?.orden?.pack_id || f.ml_order_id);
    const cancelada = f.estado === "cancelada" || v?.orden?.status === "cancelled";
    const clave = `${f.revendedor_id}|${numero}|${clase}|${cancelada ? "c" : ""}`;
    let p = out.get(clave);
    if (!p) {
      p = {
        clave, revendedor_id: f.revendedor_id, numero, ml_order_ids: [], fecha: f.creado_at, clase, comprador: v?.orden?.comprador ?? null,
        en_vivo: !!v?.orden && v.envio_leido, envio: v?.envio ?? null, cancelada, sin_stock: false,
        entregado_at: f.entregado_at, entregado_por: f.entregado_por, devolver_auto_at: f.devolver_auto_at,
        recibido_estado: f.recibido_estado, recibido_por: f.recibido_por, lineas: [],
      };
      out.set(clave, p);
    }
    if (!p.ml_order_ids.includes(f.ml_order_id)) p.ml_order_ids.push(f.ml_order_id);
    if (f.estado === "sin_stock") p.sin_stock = true;
    const l = p.lineas.find((x) => x.sku === f.sku);
    if (l) l.cantidad += f.cantidad;
    else p.lineas.push({ sku: f.sku, ml_item_id: f.ml_item_id, cantidad: f.cantidad });
  }
  return [...out.values()];
}

/** Lo que hay que juntar del depósito: unidades por SKU de los paquetes pendientes. */
export function paraJuntar(paquetes: Paquete[]): { sku: string; cantidad: number; paquetes: number }[] {
  const m = new Map<string, { sku: string; cantidad: number; paquetes: number }>();
  for (const p of paquetes.filter((x) => x.clase === "pendiente")) {
    for (const l of p.lineas) {
      const x = m.get(l.sku) ?? { sku: l.sku, cantidad: 0, paquetes: 0 };
      x.cantidad += l.cantidad;
      x.paquetes++;
      m.set(l.sku, x);
    }
  }
  return [...m.values()].sort((a, b) => b.cantidad - a.cantidad || a.sku.localeCompare(b.sku));
}
