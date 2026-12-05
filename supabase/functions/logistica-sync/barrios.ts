// Barrio de un paquete de CABA. Orden: 1) por la ubicación en el mapa oficial de barrios; 2) por el nombre que vino con
// la compra, si es un barrio oficial; 3) por el código postal (tabla logistica_cp_barrios); 4) lo que haya venido.
import datos from "./barrios_caba.json" with { type: "json" };
import { normalizar } from "./logic.ts";

type Punto = number[]; // [lng, lat]
const BARRIOS = datos.barrios as { barrio: string; anillos: Punto[][] }[];

const clave = (s: unknown) => normalizar(String(s ?? "").replace(/\./g, " "));
const POR_NOMBRE = new Map(BARRIOS.map((b) => [clave(b.barrio), b.barrio]));
for (const [otro, oficial] of Object.entries({ "paternal": "La Paternal", "boca": "La Boca", "montserrat": "Monserrat", "villa gral mitre": "Villa General Mitre" })) POR_NOMBRE.set(otro, oficial);

export const NOMBRES_BARRIOS = BARRIOS.map((b) => b.barrio);
export const barrioPorNombre = (texto: unknown): string | null => POR_NOMBRE.get(clave(texto)) ?? null;

/** Cuántas veces cruza el borde una línea desde el punto hacia el este: impar = adentro (sirve también con huecos). */
function adentro(anillos: Punto[][], x: number, y: number): boolean {
  let dentro = false;
  for (const a of anillos) {
    for (let i = 0, j = a.length - 1; i < a.length; j = i++) {
      const [xi, yi] = a[i], [xj, yj] = a[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) dentro = !dentro;
    }
  }
  return dentro;
}

export function barrioPorPunto(lat: number | null | undefined, lng: number | null | undefined): string | null {
  if (lat == null || lng == null) return null;
  return BARRIOS.find((b) => adentro(b.anillos, lng, lat))?.barrio ?? null;
}

export type CpBarrio = { cp: string; barrio: string; seguridad: number; fuente: "ventas" | "manual" };
export const SEGURIDAD_MINIMA = 60;

/** Barrio de un código postal, solo si es confiable: cargado a mano, o con un barrio claramente principal. */
export function barrioPorCP(cp: string | null, tabla: Map<string, CpBarrio>): string | null {
  const f = cp ? tabla.get(cp) : undefined;
  return f && (f.fuente === "manual" || f.seguridad >= SEGURIDAD_MINIMA) ? f.barrio : null;
}

export function barrioDe(
  c: { ambito: string; barrio: string | null; cp: string | null; datos: { lat: number | null; lng: number | null; localidad: string | null } },
  punto: { lat: number | null; lng: number | null } | undefined,
  tabla: Map<string, CpBarrio>,
): string | null {
  if (c.ambito !== "caba") return c.barrio;
  const p = c.datos.lat != null ? c.datos : punto;
  return barrioPorPunto(p?.lat, p?.lng) ?? barrioPorNombre(c.barrio) ?? barrioPorNombre(c.datos.localidad) ?? barrioPorCP(c.cp, tabla) ?? c.barrio;
}
