// Stock al instante.
//   * Depósito: se lee de Ecomm-App (SOLO LECTURA, GET /productos) y se guarda en `repo_stock_vivo`.
//   * Full: lo carga reposicion/jobs/full_stock.py en `repo_full_vivo`.
// Al servir /productos se pisa el stock de la foto diaria con el vivo y se recalculan el estado y "a reponer"
// con LA MISMA fórmula de reposicion/core.py (units_to_order y los umbrales de alerta). La velocidad no cambia.

export type Fila = Record<string, unknown>;
export type Deposito = { stock: number; actualizado_at: string };
export type Full = { full_pret: number; full_lavan: number; actualizado_at: string };

export const normSku = (s: unknown) => String(s ?? "").trim().toUpperCase();

const num = (v: unknown) => (typeof v === "number" ? v : v == null ? null : Number(v));

/** core.units_to_order: unidades para llegar a la cobertura objetivo. */
export const unidadesAPedir = (stock: number, vel: number, cobertura: number) =>
  Math.max(0, Math.round(vel * cobertura - stock));

const masDias = (hoy: string, dias: number) =>
  new Date(Date.parse(`${hoy}T00:00:00Z`) + dias * 86400000).toISOString().slice(0, 10);

type Destino = { stockCalc: string; vel: string; alerta: string; aReponer: string; sinTope?: string; dias: string; fecha: string; sufijo: string };
const DEPOSITO: Destino = {
  stockCalc: "stock_deposito", vel: "vel_diaria_deposito", alerta: "alerta_deposito", aReponer: "a_reponer_deposito",
  dias: "dias_quiebre_deposito", fecha: "fecha_quiebre_deposito", sufijo: "",
};
const full = (marca: "pret" | "lavan"): Destino => ({
  stockCalc: `stock_full_${marca}`, vel: `vel_diaria_full_${marca}`, alerta: `alerta_full_${marca}`,
  aReponer: `a_reponer_full_${marca}`, sinTope: `a_reponer_full_${marca}_sin_tope`,
  dias: `dias_quiebre_full_${marca}`, fecha: `fecha_quiebre_full_${marca}`,
  sufijo: ` FULL ${marca === "pret" ? "Pret" : "Lavan"}`,
});

/** Cambios sobre la fila calculada para un destino cuyo stock ahora es `stock`. Vacío si no hay nada que recalcular. */
export function recalcular(fila: Fila, d: Destino, stock: number, hoy: string): Fila {
  const stockViejo = num(fila[d.stockCalc]);
  const vel = num(fila[d.vel]) ?? 0;
  const cobertura = num(fila.coverage_days_usado);
  // Sin cálculo, sin control de stock, sin ventas o sin cambio: queda lo que calculó el job.
  if (stockViejo == null || !cobertura || vel <= 0 || stock === stockViejo) return {};

  let aReponer = unidadesAPedir(stock, vel, cobertura);
  if (d.sinTope) {
    // La sugerencia de Full está limitada por core.tope_full (ritmo de calendario × cobertura − stock): el tope se
    // corre lo mismo que se movió el stock. Si no estaba actuando, manda el cálculo sin tope.
    const antes = num(fila[d.aReponer]);
    const sinTopeAntes = num(fila[d.sinTope]);
    if (antes != null && sinTopeAntes != null && antes < sinTopeAntes) {
      aReponer = Math.min(aReponer, Math.max(0, antes + stockViejo - stock));
    }
  }

  const dias = Math.trunc(stock / vel);
  const alerta = stock === 0 && vel * 7 >= 1
    ? `🔴 SIN STOCK${d.sufijo}`
    : dias < 14 ? `🔴 CRÍTICO${d.sufijo}` : dias < 30 ? `🟡 BAJO${d.sufijo}` : `🟢 OK${d.sufijo}`;
  // En 0: si el cálculo ya lo tenía en 0 conserva la fecha real de quiebre; si quebró después, es hoy.
  const fecha = stock === 0 ? (stockViejo === 0 ? fila[d.fecha] : hoy) : dias < 9999 ? masDias(hoy, dias) : null;

  const cambios: Fila = { [d.aReponer]: aReponer, [d.alerta]: alerta, [d.dias]: dias < 9999 ? dias : null, [d.fecha]: fecha };
  if (d.sinTope) cambios[d.sinTope] = unidadesAPedir(stock, vel, cobertura);
  return cambios;
}

/**
 * Pisa el stock de la fila con el vivo cuando es más nuevo que la foto diaria (`stock_actualizado_at`).
 * Un SKU que no está en Ecomm-App queda con el dato de Tiendanube de la foto.
 */
export function aplicarVivo(fila: Fila, dep: Deposito | undefined, f: Full | undefined, hoy: string): Fila {
  const out: Fila = { ...fila };
  const masNuevo = (t: string) => !fila.stock_actualizado_at || Date.parse(t) > Date.parse(String(fila.stock_actualizado_at));
  const calculo = String(fila.fecha_corrida ?? "");
  // El cálculo lee el stock en vivo cuando corre: un dato anterior al cálculo no lo corrige.
  const sirve = (t: string) => masNuevo(t) && (!calculo || Date.parse(t) > Date.parse(calculo));

  if (dep && masNuevo(dep.actualizado_at)) {
    out.stock_deposito_hoy = dep.stock;
    out.stock_deposito_vivo_at = dep.actualizado_at;
    if (sirve(dep.actualizado_at)) {
      Object.assign(out, recalcular(fila, DEPOSITO, dep.stock, hoy));
      if (fila.stock_deposito != null) out.stock_deposito = dep.stock;
    }
  }
  if (f && masNuevo(f.actualizado_at)) {
    out.stock_full_vivo_at = f.actualizado_at;
    for (const marca of ["pret", "lavan"] as const) {
      const stock = marca === "pret" ? f.full_pret : f.full_lavan;
      out[`stock_full_${marca}_hoy`] = stock;
      if (sirve(f.actualizado_at)) {
        Object.assign(out, recalcular(fila, full(marca), stock, hoy));
        if (fila[`stock_full_${marca}`] != null) out[`stock_full_${marca}`] = stock;
      }
    }
  }
  return out;
}

// ─── Lectura de Ecomm-App ───────────────────────────────────────────────────

const ECOMM_PRODUCTOS = "https://admin.ecomm-app.com/api/v3/public/inventario/productos";
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Variante = { sku?: string | null; total_stock?: number | null };
type Pagina = { items?: { variants?: Variante[] }[]; pagination?: { total_pages?: number } };

/** Un mismo SKU repetido es el mismo stock físico: nunca se suma, se toma el mayor. */
export function stockPorSku(variantes: Variante[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const v of variantes) {
    const sku = normSku(v.sku);
    if (!sku || v.total_stock == null) continue;
    out.set(sku, Math.max(Number(v.total_stock), out.get(sku) ?? Number(v.total_stock)));
  }
  return out;
}

async function pagina(token: string, n: number, pedir: typeof fetch): Promise<Pagina> {
  for (let intento = 0; intento < 5; intento++) {
    const r = await pedir(`${ECOMM_PRODUCTOS}?page=${n}&limit=50&sort=sku_asc`, { headers: { Authorization: `Bearer ${token}` } });
    if (r.ok) return (await r.json()).data ?? {};
    await r.body?.cancel();
    if (r.status !== 429 && r.status < 500) throw new Error(`Ecomm-App productos página ${n} -> ${r.status}`);
    await dormir(2000 * (intento + 1));
  }
  throw new Error(`Ecomm-App no responde (página ${n})`);
}

/** Catálogo completo (~45 páginas), de a 3 en paralelo: el token admite 120 lecturas por minuto y lo comparte. */
export async function leerEcomm(token: string, pedir: typeof fetch = fetch, pausa = 500): Promise<Map<string, number>> {
  const primera = await pagina(token, 1, pedir);
  const total = Number(primera.pagination?.total_pages ?? 1);
  const paginas = [primera];
  for (let n = 2; n <= total; n += 3) {
    const tanda = [n, n + 1, n + 2].filter((x) => x <= total);
    paginas.push(...await Promise.all(tanda.map((x) => pagina(token, x, pedir))));
    await dormir(pausa);
  }
  return stockPorSku(paginas.flatMap((p) => (p.items ?? []).flatMap((i) => i.variants ?? [])));
}
