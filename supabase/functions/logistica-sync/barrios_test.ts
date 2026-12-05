// deno test supabase/functions/logistica-sync/barrios_test.ts
import { barrioDe, barrioPorCP, barrioPorNombre, barrioPorPunto, type CpBarrio, NOMBRES_BARRIOS } from "./barrios.ts";

function igual(a: unknown, b: unknown) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
}

Deno.test("barrio por ubicación, con lugares conocidos", () => {
  const lugares: [number, number][] = [
    [-34.6037, -58.3816], // Obelisco
    [-34.5813, -58.4211], // Plaza Italia
    [-34.5622, -58.4565], // Cabildo y Juramento
    [-34.6186, -58.4358], // Parque Rivadavia
    [-34.6345, -58.3631], // Caminito
    [-34.5875, -58.3931], // Cementerio de la Recoleta
    [-34.6118, -58.3630], // Puerto Madero, dique 3
    [-34.6620, -58.3650], // Avellaneda (fuera de CABA)
  ];
  igual(lugares.map(([a, b]) => barrioPorPunto(a, b)), ["San Nicolás", "Palermo", "Belgrano", "Caballito", "La Boca", "Recoleta", "Puerto Madero", null]);
  igual(NOMBRES_BARRIOS.length, 48);
});

Deno.test("barrio por nombre: con o sin acentos y con sus formas comunes", () => {
  igual(["NUÑEZ", "nunez", "Villa Gral. Mitre", "Paternal", "Montserrat", "Barrio Norte", null].map(barrioPorNombre),
    ["Núñez", "Núñez", "Villa General Mitre", "La Paternal", "Monserrat", null, null]);
});

Deno.test("el código postal solo se usa si es confiable, y la ubicación manda", () => {
  const t = new Map<string, CpBarrio>([
    ["1425", { cp: "1425", barrio: "Palermo", seguridad: 72, fuente: "ventas" }],
    ["1406", { cp: "1406", barrio: "Flores", seguridad: 45, fuente: "ventas" }],
    ["1000", { cp: "1000", barrio: "Retiro", seguridad: 0, fuente: "manual" }],
  ]);
  igual(["1425", "1406", "1000", "1999", null].map((c) => barrioPorCP(c, t)), ["Palermo", null, "Retiro", null, null]);
  const c = (x: Record<string, unknown>) => ({ ambito: "caba", barrio: null, cp: "1425", datos: { lat: null, lng: null, localidad: null }, ...x });
  igual(barrioDe(c({}), undefined, t), "Palermo");
  igual(barrioDe(c({ barrio: "Recoleta" }), undefined, t), "Recoleta");
  igual(barrioDe(c({ barrio: "Recoleta" }), { lat: -34.5622, lng: -58.4565 }, t), "Belgrano");
  igual(barrioDe(c({ barrio: "Barrio Norte", cp: "1406" }), undefined, t), "Barrio Norte");
  igual(barrioDe(c({ ambito: "gba", barrio: "Hurlingham" }), undefined, t), "Hurlingham");
});
