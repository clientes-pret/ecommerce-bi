// Cambio de precios en Tienda Nube (Pret a Home). Sin red ni base: todo entra por `Deps`, así se puede probar.
//
// Reglas que protegen la tienda:
//   1. Los precios se calculan acá, con el costo y el precio que tiene la tienda EN ESE MOMENTO (no los de la pantalla).
//   2. Solo se escribe si el precio actual es el que la persona vio ("antes") y la cuenta da lo que confirmó. Si algo
//      cambió en el medio, esa variante no se toca y se avisa.
//   3. Cada cambio queda registrado ANTES de escribir (pendiente) y después se marca aplicado o con error.
//   4. Deshacer solo vuelve atrás un precio que sigue igual a como lo dejó ese cambio.
// deno-lint-ignore-file no-explicit-any
import { calcularProducto, calcularVariante, grupoMedida, listaPara, pisoSinPerdida, problema, redondearArriba } from "./precios-calc.js";

export const MAX_VARIANTES = 40; // por pedido: la función tiene un tiempo máximo y Tienda Nube limita a ~2 cambios por segundo
export const MAX_PRODUCTOS_REVISAR = 200;
const COLORES = ["killer", "potencial", "impulsar", "rojo"];

export type Variante = {
  id: number; nombre: string; sku: string; stock: number | null; costo: number | null;
  precio: number | null; promo: number | null;
  ml?: any; // fila de mkt_ml_precios del mismo SKU (solo en estrategias con referencia Mercado Libre)
  medida?: string; // valores que no son color: las variantes de la misma medida quedan al mismo precio (precios-calc.js)
};
export type Producto = { id: number; nombre: string; variantes: Variante[] };
export type Cambio = Record<string, any>;

export type Deps = {
  /** Productos de la tienda por id (los que no existan no vienen). */
  productos: (ids: number[]) => Promise<Producto[]>;
  /** Escribe precio y promocional de una variante y devuelve lo que la tienda guardó. */
  escribir: (productId: number, variantId: number, precio: number, promo: number | null) => Promise<{ precio: number | null; promo: number | null }>;
  estrategia: (id: number) => Promise<{ id: number; nombre: string; config: any } | null>;
  comisiones: () => Promise<{ medio: string; cuotas: number; pct: number }[]>;
  registrar: (filas: Cambio[]) => Promise<Cambio[]>; // devuelve las filas con su id
  marcar: (id: number, campos: Cambio) => Promise<void>;
  cambiosDeLote: (lote: string) => Promise<Cambio[]>; // aplicados y todavía no deshechos
  /** Deja los precios nuevos en el catálogo de Marketing y asigna la estrategia (si falla no afecta a la tienda). */
  reflejar: (productId: number, precios: Map<number, { precio: number; promo: number | null }>, estrategiaId: number | null) => Promise<void>;
  /** Precios de Mercado Libre por SKU (en mayúsculas), de mkt_ml_precios. */
  preciosML: (skus: string[]) => Promise<Map<string, any>>;
};

const claveSku = (s: string) => (s || "").trim().toUpperCase();

// Estrategias con referencia Mercado Libre: a cada variante se le suma el precio de ML de su SKU.
async function conML(deps: Deps, config: any, productos: Producto[]): Promise<Producto[]> {
  if (config.referencia !== "ml") return productos;
  const skus = [...new Set(productos.flatMap((p) => p.variantes.map((v) => claveSku(v.sku))).filter(Boolean))];
  const ml = skus.length ? await deps.preciosML(skus) : new Map();
  return productos.map((p) => ({ ...p, variantes: p.variantes.map((v) => ({ ...v, ml: ml.get(claveSku(v.sku)) ?? null })) }));
}

export class Pedido extends Error {} // el pedido está mal armado o no se puede atender: se le muestra a la persona

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const igual = (a: number | null, b: number | null) => (a === null || b === null ? a === b : Math.abs(a - b) < 0.005);
const texto = (c: any): string => (c && typeof c === "object" ? c.es || Object.values(c).find(Boolean) || "" : c || "") as string;

// Una variante de la API de Tienda Nube. El promocional solo cuenta si es menor que el precio (igual que en el resto de Marketing).
export function leerVariante(v: any, atributos: string[] = []): Variante {
  const precio = num(v.price), promo = num(v.promotional_price);
  return {
    id: Number(v.id), sku: v.sku || "", nombre: (v.values || []).map(texto).filter(Boolean).join(" / "),
    stock: num(v.stock), costo: num(v.cost), precio,
    promo: promo !== null && precio !== null && promo > 0 && promo < precio ? promo : null,
    medida: grupoMedida((v.values || []).map(texto), atributos),
  };
}
export const leerProducto = (p: any): Producto => {
  const atributos = (p.attributes || []).map(texto);
  return { id: Number(p.id), nombre: texto(p.name), variantes: (p.variants || []).map((v: any) => leerVariante(v, atributos)) };
};

async function preparar(deps: Deps, estrategiaId: unknown) {
  const [estrategia, medios] = await Promise.all([deps.estrategia(Number(estrategiaId)), deps.comisiones()]);
  if (!estrategia) throw new Pedido("Esa estrategia ya no existe.");
  const config = { ...estrategia.config };
  const lista = medios.map((m) => ({ ...m, pct: Number(m.pct) }));
  const mal = problema(config, lista);
  if (mal) throw new Pedido(mal);
  return { estrategia, config, medios: lista };
}

// Qué pasaría con una variante: precios nuevos o el motivo por el que no se toca. `calculo` = su resultado dentro de
// calcularProducto (con el precio unificado de su medida); sin él se calcula sola.
export function plan(v: Variante, config: any, medios: any[], color: string, calculo?: any) {
  const base = { id: v.id, nombre: v.nombre, sku: v.sku, stock: v.stock, costo: v.costo, precio_antes: v.precio, promo_antes: v.promo };
  if (v.precio === null || v.precio <= 0) return { ...base, motivo: "sin precio publicado" };
  const r: any = calculo ?? calcularVariante({ costo: v.costo, precio: v.precio, promo: v.promo, ml: v.ml }, config, medios, color);
  if (r.motivo) return { ...base, motivo: r.motivo };
  return {
    ...base, lista: r.lista, promo: r.promo, cambia: !(igual(v.precio, r.lista) && igual(v.promo, r.promo)), cambio_pct: r.cambio,
    ganancia_antes: r.gananciaActual, ganancia_nueva: r.gananciaNueva, roi_antes: r.roiActual, roi_nuevo: r.roiNuevo,
    transfer_antes: r.roiTransferActual, transfer_nuevo: r.roiTransferNuevo, ...(r.unificado ? { unificado: true } : {}),
    ...(r.usaML ? { usa_ml: true, ml_tipo: r.mlTipo, ml_tarjeta: r.mlTarjeta, ml_tachado: r.mlTachado, ml_lista_base: r.mlListaBase, ml_no_llega: r.mlNoLlega } : {}),
  };
}

// Planes de todas las variantes de un producto, con el precio unificado por medida. Las que no tienen precio publicado no
// entran en la unificación (no se tocan).
export function planesProducto(p: Producto, config: any, medios: any[], col: string): Map<number, any> {
  const conPrecio = p.variantes.filter((v) => v.precio !== null && v.precio > 0);
  const calc = new Map(calcularProducto(conPrecio.map((v) => ({ costo: v.costo, precio: v.precio, promo: v.promo, ml: v.ml, medida: v.medida, id: v.id })), config, medios, col)
    .map((x: any) => [x.v.id, x.r]));
  return new Map(p.variantes.map((v) => [v.id, plan(v, config, medios, col, calc.get(v.id))]));
}

const color = (c: unknown) => (COLORES.includes(c as string) ? (c as string) : "rojo");

// Paso "Revisar": no escribe nada.
export async function revisar(deps: Deps, pedido: { estrategia_id: number; productos: { product_id: number; color: string }[] }) {
  const lista = pedido.productos || [];
  if (!lista.length) throw new Pedido("No hay productos elegidos.");
  if (lista.length > MAX_PRODUCTOS_REVISAR) throw new Pedido(`Se revisan de a ${MAX_PRODUCTOS_REVISAR} productos.`);
  const { config, medios } = await preparar(deps, pedido.estrategia_id);
  const tienda = new Map((await conML(deps, config, await deps.productos(lista.map((p) => Number(p.product_id))))).map((p) => [p.id, p]));
  const productos = [], faltan: number[] = [];
  for (const x of lista) {
    const p = tienda.get(Number(x.product_id));
    if (!p) { faltan.push(Number(x.product_id)); continue; }
    const planes = planesProducto(p, config, medios, color(x.color));
    productos.push({ product_id: p.id, nombre: p.nombre, color: color(x.color), variantes: p.variantes.map((v) => planes.get(v.id)) });
  }
  return { productos, faltan };
}

type ParaAplicar = { product_id: number; color: string; variant_id: number; precio_antes: number; promo_antes: number | null; lista: number; promo: number | null };

// Registra y escribe un precio. Devuelve el problema en palabras, o null si quedó como se pidió.
async function escribirUno(
  deps: Deps, de: { estrategia: { id: number; nombre: string }; lote: string; quien: { id: string | null; nombre: string } },
  p: Producto, v: Variante, n: { lista: number; promo: number | null },
): Promise<string | null> {
  const [fila] = await deps.registrar([{
    lote: de.lote, usuario: de.quien.id, usuario_nombre: de.quien.nombre, estrategia_id: de.estrategia.id, estrategia_nombre: de.estrategia.nombre,
    product_id: p.id, producto: p.nombre, variant_id: v.id, variante: v.nombre, sku: v.sku, costo: v.costo,
    precio_antes: v.precio, promo_antes: v.promo, precio_despues: n.lista, promo_despues: n.promo, estado: "pendiente",
  }]);
  try {
    const guardado = await deps.escribir(p.id, v.id, n.lista, n.promo);
    if (!igual(guardado.precio, n.lista) || !igual(guardado.promo, n.promo)) {
      const detalle = `La tienda guardó otro precio: ${guardado.precio ?? "—"} / ${guardado.promo ?? "sin promocional"}.`;
      // Quedó escrito algo distinto de lo pedido: se registra lo que quedó, así "deshacer" lo puede volver atrás.
      await deps.marcar(fila.id, { estado: "aplicado", precio_despues: guardado.precio, promo_despues: guardado.promo, detalle });
      return detalle;
    }
    await deps.marcar(fila.id, { estado: "aplicado" });
    return null;
  } catch (e) {
    const detalle = `No se pudo cambiar: ${(e as Error).message}`;
    await deps.marcar(fila.id, { estado: "error", detalle });
    return detalle;
  }
}

export async function aplicar(deps: Deps, pedido: { estrategia_id: number; lote: string; cambios: ParaAplicar[] }, quien: { id: string; nombre: string }) {
  const cambios = pedido.cambios || [];
  if (!cambios.length) throw new Pedido("No hay precios para cambiar.");
  if (cambios.length > MAX_VARIANTES) throw new Pedido(`Se cambian de a ${MAX_VARIANTES} precios.`);
  if (!/^[0-9a-f-]{36}$/i.test(pedido.lote || "")) throw new Pedido("Falta el identificador del cambio.");
  const { estrategia, config, medios } = await preparar(deps, pedido.estrategia_id);
  const ids = [...new Set(cambios.map((c) => Number(c.product_id)))];
  const tienda = new Map((await conML(deps, config, await deps.productos(ids))).map((p) => [p.id, p]));
  const resultados: { product_id: number; variant_id: number; ok: boolean; detalle?: string }[] = [];
  for (const pid of ids) {
    const p = tienda.get(pid), hechos = new Map<number, { precio: number; promo: number | null }>();
    const planes = new Map<string, Map<number, any>>(); // por color: el plan se arma con todas las variantes del producto
    const planDe = (v: Variante, col: string) => {
      if (!planes.has(col)) planes.set(col, planesProducto(p!, config, medios, col));
      return planes.get(col)!.get(v.id);
    };
    for (const c of cambios.filter((x) => Number(x.product_id) === pid)) {
      const falla = (detalle: string) => resultados.push({ product_id: pid, variant_id: Number(c.variant_id), ok: false, detalle });
      const v = p?.variantes.find((x) => x.id === Number(c.variant_id));
      if (!p || !v) { falla("Ya no está en la tienda."); continue; }
      if (!igual(v.precio, num(c.precio_antes)) || !igual(v.promo, num(c.promo_antes))) { falla("El precio cambió en la tienda desde que lo revisaste."); continue; }
      const n: any = planDe(v, color(c.color));
      if (n.motivo) { falla(`No se puede calcular: ${n.motivo}.`); continue; }
      if (!igual(n.lista, num(c.lista)) || !igual(n.promo, num(c.promo))) { falla("La cuenta cambió (costo, comisiones o estrategia) desde que lo revisaste."); continue; }
      if (!n.cambia) { resultados.push({ product_id: pid, variant_id: v.id, ok: true, detalle: "Ya tenía ese precio." }); continue; }
      const mal = await escribirUno(deps, { estrategia, lote: pedido.lote, quien }, p, v, n);
      if (mal) { falla(mal); continue; }
      hechos.set(v.id, { precio: n.lista, promo: n.promo });
      resultados.push({ product_id: pid, variant_id: v.id, ok: true });
    }
    if (hechos.size) await deps.reflejar(pid, hechos, estrategia.id).catch((e) => console.error("No se pudo reflejar el cambio", pid, e));
  }
  return { resultados };
}

// Vuelve atrás un cambio (de a MAX_VARIANTES). `quedan` = cuántos faltan después de este pedido.
export async function deshacer(deps: Deps, pedido: { lote: string }, quien: { id: string; nombre: string }) {
  const todos = await deps.cambiosDeLote(pedido.lote);
  const tanda = todos.slice(0, MAX_VARIANTES);
  const tienda = new Map((await deps.productos([...new Set(tanda.map((c) => Number(c.product_id)))])).map((p) => [p.id, p]));
  const resultados: { product_id: number; variant_id: number; ok: boolean; detalle?: string }[] = [];
  const hechos = new Map<number, Map<number, { precio: number; promo: number | null }>>();
  for (const c of tanda) {
    const pid = Number(c.product_id), vid = Number(c.variant_id);
    const anotar = async (estado: string, detalle: string | null) => {
      await deps.marcar(c.id, { estado, detalle, deshecho_por: quien.nombre, deshecho_at: new Date().toISOString() });
      resultados.push({ product_id: pid, variant_id: vid, ok: estado === "deshecho", ...(detalle ? { detalle } : {}) });
    };
    const v = tienda.get(pid)?.variantes.find((x) => x.id === vid);
    if (!v) { await anotar("no_deshecho", "Ya no está en la tienda."); continue; }
    if (!igual(v.precio, num(c.precio_despues)) || !igual(v.promo, num(c.promo_despues))) {
      await anotar("no_deshecho", "El precio volvió a cambiar después: se dejó como está."); continue;
    }
    try {
      const g = await deps.escribir(pid, vid, Number(c.precio_antes), num(c.promo_antes));
      if (!igual(g.precio, num(c.precio_antes)) || !igual(g.promo, num(c.promo_antes))) throw new Error("la tienda guardó otro precio");
      await anotar("deshecho", null);
      if (!hechos.has(pid)) hechos.set(pid, new Map());
      hechos.get(pid)!.set(vid, { precio: Number(c.precio_antes), promo: num(c.promo_antes) });
    } catch (e) {
      // Sigue "aplicado": se puede volver a intentar.
      resultados.push({ product_id: pid, variant_id: vid, ok: false, detalle: `No se pudo deshacer: ${(e as Error).message}` });
    }
  }
  for (const [pid, precios] of hechos) await deps.reflejar(pid, precios, null).catch((e) => console.error("No se pudo reflejar", pid, e));
  return { resultados, quedan: todos.length - tanda.length };
}

// ── Reajuste automático (cada DIAS_AUTO días, lo corre reposicion/mkt_precio_auto.ts) ──────────────────────────────
export const DIAS_AUTO = 5;
export const TOPE_AUTO = 10; // % máximo que se mueve el precio que paga el cliente en cada vuelta

// El mismo cálculo que a mano, pero sin moverse más de TOPE_AUTO % de una vez (el resto queda para la vuelta siguiente).
// Estrategias con config.sin_tope (opción «Sin tope por vuelta», pedido del usuario 18/12/2026 para PRET Fabricación): sin escalonar.
export function planEscalonado(v: Variante, config: any, medios: any[], col: string, calculado?: any) {
  const n: any = calculado ?? plan(v, config, medios, col);
  if (n.motivo || !n.cambia) return n;
  const hoy = v.promo ?? v.precio!, nuevo = n.promo ?? n.lista;
  if (config.sin_tope === true || Math.abs(nuevo / hoy - 1) * 100 <= TOPE_AUTO + 1e-9) return n;
  const paso = Number(config.redondeo) > 0 ? Number(config.redondeo) : 1;
  const sube = nuevo > hoy;
  const final = sube ? Math.floor(hoy * (1 + TOPE_AUTO / 100) / paso + 1e-6) * paso : redondearArriba(hoy * (1 - TOPE_AUTO / 100), paso);
  if (sube ? final <= hoy : final >= hoy) return { ...n, lista: v.precio, promo: v.promo, cambia: false };
  // Con referencia Mercado Libre: el tachado de ML si queda arriba del precio con tarjeta; si no, el % OFF.
  const base = n.usa_ml ? (n.ml_lista_base && n.ml_lista_base > final ? n.ml_lista_base : redondearArriba(final / (1 - Number(config.off_pct) / 100), paso))
    : config.lista_modo === "actual" ? v.precio!
    : config.lista_modo === "mult" ? redondearArriba(Number(v.costo) * Number(config.mult_lista), paso)
    : redondearArriba(final / (1 - Number(config.off_pct) / 100), paso);
  const lista = Math.max(base, final), promo = lista > final ? final : null;
  return { ...n, lista, promo, cambia: !(igual(v.precio, lista) && igual(v.promo, promo)), escalonado: true };
}

// Escalonado con precio unificado: cada variante da su paso (tope TOPE_AUTO % desde SU precio de hoy) y las de la misma
// medida toman el más bajo de esos pasos (nunca a pérdida: ver pisoSinPerdida), así quedan iguales. Si hoy tenían precios distintos, la que estaba más cara
// puede bajar más que el tope en esa vuelta (es lo que cuesta igualarlas); en las vueltas siguientes ya van juntas.
export function planesAutomaticos(p: Producto, config: any, medios: any[], col: string): Map<number, any> {
  const unificados = planesProducto(p, config, medios, col);
  const pasos = new Map(p.variantes.map((v) => [v.id, planEscalonado(v, config, medios, col, unificados.get(v.id))]));
  const grupos = new Map<string, Variante[]>();
  for (const v of p.variantes) {
    const n = pasos.get(v.id);
    if (v.medida == null || n.motivo || (v.stock !== null && v.stock <= 0)) continue;
    if (!grupos.has(v.medida)) grupos.set(v.medida, []);
    grupos.get(v.medida)!.push(v);
  }
  const precioDe = new Map<string, any>(); // precio final de cada medida (el de sus variantes con stock)
  for (const [medida, g] of grupos) {
    const fin = (v: Variante) => { const n = pasos.get(v.id); return n.promo ?? n.lista; };
    let base = pasos.get(g.reduce((a, v) => (fin(v) < fin(a) ? v : a)).id);
    const piso = pisoSinPerdida(g, config, medios), finBase = base.promo ?? base.lista;
    if (finBase < piso) {
      const lista = Math.max(listaPara(piso, { lista: base.lista, usaML: base.usa_ml, mlListaBase: base.ml_lista_base }, config), piso);
      base = { ...base, lista, promo: lista > piso ? piso : null };
    }
    precioDe.set(medida, base);
    if (g.length < 2) continue;
    for (const v of g) {
      const n = pasos.get(v.id);
      if (igual(n.lista, base.lista) && igual(n.promo, base.promo)) continue;
      pasos.set(v.id, { ...n, lista: base.lista, promo: base.promo, cambia: !(igual(v.precio, base.lista) && igual(v.promo, base.promo)), unificado: true });
    }
  }
  // Sin stock (18/12/2026, pedido del usuario): toman el precio de los colores con stock de su medida, para que toda la
  // publicación se vea igual. Si ningún color de esa medida tiene stock, no se tocan (como antes).
  for (const v of p.variantes) {
    const n = pasos.get(v.id), base = v.medida == null ? null : precioDe.get(v.medida);
    if (!(v.stock !== null && v.stock <= 0) || !base || n.motivo) continue;
    pasos.set(v.id, { ...n, lista: base.lista, promo: base.promo, cambia: !(igual(v.precio, base.lista) && igual(v.promo, base.promo)), unificado: true, igualaSinStock: true });
  }
  return pasos;
}

export type Ultimo = { estado: string; precio_despues: unknown; promo_despues: unknown };

// No se pisa lo que decidió una persona: un cambio deshecho, o un precio tocado a mano después del último cambio del sistema.
export function tocadoAMano(v: Variante, ultimo: Ultimo | undefined): boolean {
  if (!ultimo || ultimo.estado === "error") return false;
  if (ultimo.estado !== "aplicado") return true;
  return !igual(v.precio, num(ultimo.precio_despues)) || !igual(v.promo, num(ultimo.promo_despues));
}

// productos: los asignados a esa estrategia, con su color. `ultimos`: último registro de cada variante.
export async function automatico(
  deps: Deps,
  pedido: {
    estrategia_id: number; lote: string; productos: { product_id: number; color: string }[]; ultimos: Map<number, Ultimo>; escribir: boolean;
    quien?: string; // nombre en el historial (por defecto «Automático»)
    soloSinStock?: boolean; // solo iguala colores sin stock al precio de su medida (no mueve los que tienen stock)
  },
) {
  const { estrategia, config, medios } = await preparar(deps, pedido.estrategia_id);
  const r = { cambiados: 0, escalonados: 0, iguales: 0, a_mano: 0, sin_calcular: 0, errores: 0 };
  const tienda = new Map((await conML(deps, config, await deps.productos(pedido.productos.map((x) => x.product_id)))).map((p) => [p.id, p]));
  for (const x of pedido.productos) {
    const p = tienda.get(x.product_id), hechos = new Map<number, { precio: number; promo: number | null }>();
    if (!p) continue;
    const planes = planesAutomaticos(p, config, medios, color(x.color));
    for (const v of p.variantes) {
      const n: any = planes.get(v.id);
      // Sin stock solo se toca para igualarla al precio de su medida (stock null = sin límite).
      if (v.stock !== null && v.stock <= 0 && !n.igualaSinStock) continue;
      if (pedido.soloSinStock && !n.igualaSinStock) continue;
      if (tocadoAMano(v, pedido.ultimos.get(v.id))) { r.a_mano++; continue; }
      if (n.motivo) { r.sin_calcular++; continue; }
      if (!n.cambia) { r.iguales++; continue; }
      if (pedido.escribir) {
        const mal = await escribirUno(deps, { estrategia, lote: pedido.lote, quien: { id: null, nombre: pedido.quien || "Automático" } }, p, v, n);
        if (mal) { r.errores++; continue; }
        hechos.set(v.id, { precio: n.lista, promo: n.promo });
      }
      r.cambiados++;
      if (n.escalonado) r.escalonados++;
    }
    if (hechos.size) await deps.reflejar(p.id, hechos, estrategia.id).catch((e) => console.error("No se pudo reflejar el cambio", p.id, e));
  }
  return r;
}
