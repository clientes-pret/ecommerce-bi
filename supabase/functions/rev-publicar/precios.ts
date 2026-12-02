// supabase/functions/rev-publicar/precios.ts
//
// Cuentas de precios con los cargos REALES de Mercado Libre (sin red ni base: se prueban en precios_test.ts).
// Decisiones del usuario (1/12/2026), después de ver 165 publicaciones de revendedores con pérdida:
//   - La ganancia se calcula con la comisión y el cargo fijo reales (los informa ML por precio, categoría y tipo), el
//     envío que paga el vendedor desde $33.000, un 5 % de impuestos (rev_config 'impuestos_pct') y el costo mayorista.
//   - Si se puede ganar lo pedido por debajo de $33.000, se usa ese precio (no se paga envío).
//   - Cuando el precio está en $33.000 o más y bajar a $32.999 deja más plata, se ofrece.

export const ENVIO_GRATIS_DESDE = 33000;
export const TOPE_SIN_ENVIO = ENVIO_GRATIS_DESDE - 1;
export const IMPUESTOS_PCT_DEFECTO = 5;
/** «Muy por debajo de Pret»: más de 10 % más barato que la publicación más barata de Pret a Home. */
export const LIMITE_BAJO_PRET = 0.9;

/** Cargo de venta de ML para un precio: porcentaje, parte fija y total en pesos. */
export interface Cargo { pct: number; fijo: number; total: number }
export type BuscarCargo = (precio: number) => Promise<Cargo>;

export interface Datos {
  costo: number;                 // lo que el vendedor le paga a Pret a Home (mayorista); cuentas propias: el costo
  impuestosPct: number;
  envio: number | null;          // lo que paga el vendedor cuando el envío es a su cargo; null = no se pudo saber
}

export interface Cuenta { precio: number; cargo: number; envio: number; impuestos: number; costo: number; queda: number; quedaPct: number }

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Lo que queda al vender a `precio`. `pagaEnvio` fuerza el envío (publicaciones con envío gratis debajo del tope).
 *  null si hay que pagar envío y no se sabe cuánto es. */
export async function cuenta(precio: number, d: Datos, cargos: BuscarCargo, pagaEnvio?: boolean): Promise<Cuenta | null> {
  if (!(precio > 0) || !(d.costo > 0)) return null;
  const paga = pagaEnvio ?? precio >= ENVIO_GRATIS_DESDE;
  if (paga && d.envio == null) return null;
  const cargo = (await cargos(precio)).total, envio = paga ? d.envio! : 0, impuestos = r2(precio * d.impuestosPct / 100);
  const queda = r2(precio - cargo - envio - impuestos - d.costo);
  return { precio, cargo, envio, impuestos, costo: d.costo, queda, quedaPct: r2(queda / precio * 100) };
}

/** El precio más bajo del tramo [desde, hasta] que deja al menos `ganancia` % del precio. null si no existe. */
async function enTramo(ganancia: number, d: Datos, cargos: BuscarCargo, desde: number, hasta: number): Promise<number | null> {
  const paga = desde >= ENVIO_GRATIS_DESDE;
  if (paga && d.envio == null) return null;
  const alcanza = async (p: number) => { const c = await cuenta(p, d, cargos, paga); return !!c && c.queda >= p * ganancia / 100 - 0.5; };
  let p = Math.min(hasta, Math.max(desde, Math.ceil(d.costo / Math.max(0.05, 0.7 - ganancia / 100))));
  const probados = new Set<number>();
  for (let i = 0; i < 8; i++) {
    const c = await cargos(p);
    const resto = 1 - (c.pct + d.impuestosPct + ganancia) / 100;
    if (resto < 0.05) return null;
    const q = Math.max(desde, Math.ceil((c.fijo + (paga ? d.envio! : 0) + d.costo) / resto));
    if (q > hasta) {
      // La cuenta pide un precio fuera del tramo: sirve el borde solo si con sus propios cargos alcanza.
      if (p === hasta) return await alcanza(hasta) ? hasta : null;
      p = hasta; continue;
    }
    if (probados.has(q)) { p = Math.max(p, q); break; }   // el cargo fijo cambia por escalón: no oscilar
    probados.add(p); p = q;
    if (Math.abs((await cargos(p)).fijo - c.fijo) < 0.5 && Math.abs((await cargos(p)).pct - c.pct) < 0.001) break;
  }
  // Se confirma con el cargo real de ese precio; si un escalón lo dejó corto, se sube de a poco.
  for (let i = 0; i < 40 && p <= hasta; i++) {
    if (await alcanza(p)) return p;
    p = Math.ceil(p * 1.01);
  }
  return null;
}

/** Precio para ganar `ganancia` % neto: primero debajo de $33.000 (sin envío); si no se llega, de $33.000 para arriba
 *  contando el envío. null si no se puede calcular (sin costo, envío desconocido o ganancia imposible). */
export async function precioParaGanancia(ganancia: number, d: Datos, cargos: BuscarCargo): Promise<number | null> {
  if (!(d.costo > 0) || !(ganancia >= 0)) return null;
  return await enTramo(ganancia, d, cargos, 1, TOPE_SIN_ENVIO) ?? await enTramo(ganancia, d, cargos, ENVIO_GRATIS_DESDE, 100_000_000);
}

/** La oferta de bajar de $33.000: solo si desde ese precio, quedando en $32.999 se gana MÁS que al precio actual. */
export async function convieneBajar(precio: number, d: Datos, cargos: BuscarCargo): Promise<Cuenta | null> {
  if (precio < ENVIO_GRATIS_DESDE) return null;
  const [hoy, abajo] = [await cuenta(precio, d, cargos), await cuenta(TOPE_SIN_ENVIO, d, cargos, false)];
  return hoy && abajo && abajo.queda > hoy.queda ? abajo : null;
}

// ── «Publicar en mi cuenta»: cada color con SU costo y SU precio (2/12/2026) ──
// Antes se tomaba el costo más alto de los colores elegidos y se ponía un solo precio: un color con el costo mal cargado
// (o de un diseño más caro) subía el precio de todos.
export interface Color { sku: string; costo: number; dims: string | null }
export type BuscarEnvio = (dims: string) => Promise<{ costo: number; estimado: boolean } | null>;
export interface CotizacionColor {
  costo: number | null; sugerido: number | null; envio_desconocido: boolean; sin_medidas: boolean; envio_estimado: boolean;
  cuenta: Cuenta | null; bajar: Cuenta | null;
}

/** Para cada color: el precio que deja `ganancia` % con su costo y, para el precio elegido (el escrito a mano o ese), la cuenta. */
export async function cotizarColores(colores: Color[], ganancia: number, impuestosPct: number, manual: (sku: string) => number,
  envioDe: BuscarEnvio, cargos: BuscarCargo): Promise<Record<string, CotizacionColor>> {
  const envios = new Map<string, Awaited<ReturnType<BuscarEnvio>>>();
  const hechas = new Map<string, CotizacionColor>(); // los colores con mismo costo, paquete y precio dan lo mismo
  const out: Record<string, CotizacionColor> = {};
  for (const col of colores) {
    const aMano = manual(col.sku) > 0 ? Math.round(manual(col.sku)) : 0;
    const clave = `${col.costo}|${col.dims}|${aMano}`;
    let q = hechas.get(clave);
    if (!q) {
      if (col.dims && !envios.has(col.dims)) envios.set(col.dims, await envioDe(col.dims));
      const e = col.dims ? envios.get(col.dims) ?? null : null;
      const datos = { costo: col.costo, impuestosPct, envio: e?.costo ?? null };
      const sugerido = await precioParaGanancia(ganancia, datos, cargos);
      const precio = aMano || sugerido;
      q = {
        costo: col.costo > 0 ? col.costo : null, sugerido, envio_desconocido: datos.envio == null, sin_medidas: !col.dims,
        envio_estimado: !!e?.estimado, cuenta: precio ? await cuenta(precio, datos, cargos) : null,
        bajar: precio && col.costo > 0 ? await convieneBajar(precio, datos, cargos) : null,
      };
      hechas.set(clave, q);
    }
    out[col.sku] = q;
  }
  return out;
}

export type Clave = "ganancia" | "bajo33" | "pret";
export interface Opcion extends Cuenta { clave: Clave }

/** Precios para corregir una publicación: ganar el 10 %, bajar de $33.000 (si deja más que hoy) y el precio de Pret. */
export async function opciones(precioHoy: number, pagaEnvioHoy: boolean, pret: number | null, ganancia: number, d: Datos, cargos: BuscarCargo): Promise<Opcion[]> {
  const out: Opcion[] = [];
  const g = await precioParaGanancia(ganancia, d, cargos);
  if (g != null) { const c = await cuenta(g, d, cargos); if (c) out.push({ clave: "ganancia", ...c }); }
  if (precioHoy >= ENVIO_GRATIS_DESDE) {
    const hoy = await cuenta(precioHoy, d, cargos, pagaEnvioHoy), abajo = await cuenta(TOPE_SIN_ENVIO, d, cargos, false);
    if (abajo && (!hoy || abajo.queda > hoy.queda)) out.push({ clave: "bajo33", ...abajo });
  }
  if (pret != null && pret > 0) { const c = await cuenta(Math.round(pret), d, cargos); if (c) out.push({ clave: "pret", ...c }); }
  return out;
}

/** Medidas del paquete (atributos SELLER_PACKAGE_* de ML) → texto "AltoxAnchoxLargo,peso" que pide el cálculo de envío. */
export function dimensiones(attrs: { id: string; value_name?: string | null }[] | undefined): string | null {
  const n = ["HEIGHT", "WIDTH", "LENGTH", "WEIGHT"].map((k) => {
    const v = attrs?.find((a) => a.id === `SELLER_PACKAGE_${k}`)?.value_name;
    const [num, unidad] = String(v ?? "").trim().replace(",", ".").split(/\s+/);
    let x = Number(num);
    if (k === "WEIGHT" && unidad === "kg") x *= 1000;
    return Math.round(x);
  });
  return n.every((x) => Number.isFinite(x) && x > 0) ? `${n[0]}x${n[1]}x${n[2]},${n[3]}` : null;
}

/** Peso que factura Mercado Libre en gramos: el mayor entre el real y el volumétrico (1 kg cada 4.000 cm³). `dims` = "AltoxAnchoxLargo,peso". */
export function pesoFacturableG(dims: string | null): number | null {
  if (!dims) return null;
  const [caja, peso] = dims.split(","), [a, b, c] = caja.split("x").map(Number), real = Number(peso);
  const g = Math.max(real, (a * b * c) / 4000 * 1000);
  return Number.isFinite(g) && g > 0 ? Math.round(g) : null;
}

/** Un envío ya medido por Mercado Libre: peso facturable (g) y lo que cobró al vendedor. */
export interface MuestraEnvio { g: number; envio: number }
export const MUESTRAS_MIN = 5;

/** ESTIMA lo que cuesta el envío de un paquete cuando Mercado Libre no lo informa: toma los envíos ya medidos de paquetes de
 *  peso parecido (±20 %, hasta 15) y devuelve el valor del cuartil alto, para no quedar corto. null si hay muy pocos parecidos. */
export function estimarEnvio(g: number | null, muestras: MuestraEnvio[]): number | null {
  if (!g || g <= 0) return null;
  const cerca = muestras.filter((m) => m.g > 0 && m.envio > 0 && Math.abs(m.g / g - 1) <= 0.2)
    .sort((a, b) => Math.abs(a.g - g) - Math.abs(b.g - g)).slice(0, 15);
  if (cerca.length < MUESTRAS_MIN) return null;
  const v = cerca.map((m) => m.envio).sort((a, b) => a - b);
  return Math.round(v[Math.min(v.length - 1, Math.floor(v.length * 0.75))] / 10) * 10;
}

/** Medidas del paquete declaradas (cm y gramos), o null si falta alguna. */
export function medidasNumeros(attrs: { id: string; value_name?: string | null }[] | undefined): { alto: number; ancho: number; largo: number; peso_g: number } | null {
  const d = dimensiones(attrs);
  if (!d) return null;
  const [caja, peso] = d.split(",");
  const [alto, ancho, largo] = caja.split("x").map(Number);
  return { alto, ancho, largo, peso_g: Number(peso) };
}

/** Lo que ve un revendedor de una fila: sin los precios de Pret a Home (ni la opción de igualarlos), para que no los compare. */
export function sinPrecioDePret<T extends Record<string, unknown>>(fila: T): T {
  const ops = Array.isArray(fila.opciones) ? (fila.opciones as { clave?: string }[]).filter((o) => o?.clave !== "pret") : [];
  return { ...fila, pret: null, pret_final: null, opciones: ops };
}

/** Pestaña que se puede pedir: «debajo de Pret» es solo del administrador (los revendedores solo ven las que pierden). */
export function vistaPermitida(admin: boolean, pedida: unknown): "pierde" | "bajo" | null {
  if (pedida === "bajo") return admin ? "bajo" : null;
  return "pierde";
}

// ── Aplicar un cambio de precio desde el panel «Precios bajos» ──
export interface Cambio { revendedor_id: number; ml_item_id: string; precio_actual: number; precio_nuevo: number }
export const MAX_CAMBIOS_POR_PEDIDO = 20;

/** Revisa lo que manda el navegador. */
export function leerCambios(v: unknown): { ok: true; cambios: Cambio[] } | { ok: false; error: string } {
  if (!Array.isArray(v) || !v.length) return { ok: false, error: "No hay cambios para aplicar." };
  if (v.length > MAX_CAMBIOS_POR_PEDIDO) return { ok: false, error: `Son demasiados cambios juntos (máximo ${MAX_CAMBIOS_POR_PEDIDO}).` };
  const vistos = new Set<string>(), cambios: Cambio[] = [];
  for (const x of v as Record<string, unknown>[]) {
    const c = { revendedor_id: Number(x?.revendedor_id), ml_item_id: String(x?.ml_item_id ?? ""), precio_actual: Number(x?.precio_actual), precio_nuevo: Math.round(Number(x?.precio_nuevo)) };
    if (!Number.isInteger(c.revendedor_id) || !/^ML[A-Z]\d{6,15}$/.test(c.ml_item_id)) return { ok: false, error: "Hay una publicación mal indicada." };
    if (!(c.precio_actual > 0) || !(c.precio_nuevo > 0) || c.precio_nuevo > 100_000_000) return { ok: false, error: "Hay un precio inválido." };
    if (vistos.has(c.ml_item_id)) return { ok: false, error: "Hay una publicación repetida." };
    vistos.add(c.ml_item_id); cambios.push(c);
  }
  return { ok: true, cambios };
}

/** ¿Se puede aplicar? Se compara contra lo que está HOY en Mercado Libre. Devuelve el motivo si no. */
export function motivoNoAplicar(c: Cambio, hoy: { status?: string; price?: number }, minimo: number | null): string | null {
  if (hoy.status !== "active" && hoy.status !== "paused") return "La publicación ya no está activa ni pausada.";
  if (Math.abs(Number(hoy.price) - c.precio_actual) > 1) return `El precio cambió mientras mirabas (ahora es $ ${Number(hoy.price).toLocaleString("es-AR")}). Actualizá la lista.`;
  if (minimo != null && c.precio_nuevo < minimo) return `Queda debajo del precio mínimo ($ ${minimo.toLocaleString("es-AR")}).`;
  if (c.precio_nuevo > c.precio_actual * 10 || c.precio_nuevo < c.precio_actual / 10) return "El precio nuevo es 10 veces distinto del actual: revisalo.";
  return null;
}
