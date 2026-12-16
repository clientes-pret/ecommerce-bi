// supabase/functions/rev-publicar/precios_ml.ts
//
// Panel «Precios bajos» y cargos reales de Mercado Libre (1/12/2026). Las cuentas están en precios.ts.
//   - Cargos: GET /sites/MLA/listing_prices (comisión + cargo fijo por precio, categoría y tipo).
//   - Envío a cargo del vendedor: GET /users/{id}/shipping_options/free (por publicación o por medidas del paquete).
//   - El análisis de cada publicación activa se guarda en rev_precios_analisis (se revisa cada 4 h desde la corrida
//     de cada minuto) y cada cambio de precio hecho desde el panel queda en rev_precio_cambios.
//   - Solo escribe en Mercado Libre en aplicarCambios(), que lo pide una persona desde el panel.

import { mlGet, type Revendedor, tokenValido, COLUMNAS_REVENDEDOR } from "../_shared/rev_ml.ts";
import { erroresML } from "./logic.ts";
import { LimiteML, mlEnviar, supabase, tokenPret } from "./nucleo.ts";
import {
  alcanzaConVerificar, type BuscarCargo, decidirEnvio, type EnvioDudoso, envioSospechoso, campanaCuotas, type Cambio, cargoPorCuotas, envioDePublicacion, cuenta, type Datos, dimensiones, ENVIO_GRATIS_DESDE, estimarEnvio, huellaAnalisis, IMPUESTOS_PCT_DEFECTO, LIMITE_BAJO_PRET, MARGENES_PANEL, medidasNumeros, motivoNoAplicar, type MuestraEnvio, opciones, pesoFacturableG, precioParaGanancia,
} from "./precios.ts";

/** Versión del cálculo guardado: 2 = compara con el precio FINAL de Pret (con promoción) y guarda el detalle del paquete. */
export const VERSION_ANALISIS = 2;

export const GANANCIA_PANEL = 10;
/** Cada cuánto se revisa una publicación. Revisar es barato si nada cambió (ver analizar con `atajo`). */
export const REVISAR_CADA_HORAS = 4;

export async function impuestosPct(): Promise<number> {
  const { data } = await supabase.from("rev_config").select("valor").eq("clave", "impuestos_pct").maybeSingle();
  const v = Number(data?.valor);
  return data && Number.isFinite(v) && v >= 0 && v < 50 ? v : IMPUESTOS_PCT_DEFECTO;
}

// ───────────────────────── cargos y envío ─────────────────────────
const cargosGuardados = new Map<string, Awaited<ReturnType<BuscarCargo>>>();

export function cargosML(token: string, categoria: string, tipo: string, campana: string | null = null): BuscarCargo {
  return async (precio) => {
    const p = Math.round(precio), k = `${categoria}|${tipo}|${campana ?? ""}|${p}`;
    const g = cargosGuardados.get(k);
    if (g) return g;
    const url = `/sites/MLA/listing_prices?price=${p}&listing_type_id=${tipo}&category_id=${categoria}`;
    let r = await mlGet<unknown>(token, campana ? `${url}&tags=${campana}` : url);
    // Si ML no acepta la campaña, se usa el cargo común del tipo (el más caro en Premium: nunca promete de más).
    if (campana && r.status >= 400 && r.status !== 429) { console.warn(`cargos con ${campana}: HTTP ${r.status}`); r = await mlGet<unknown>(token, url); }
    if (r.status === 429) throw new LimiteML("Mercado Libre pidió ir más despacio.");
    const x = (Array.isArray(r.body) ? r.body[0] : r.body) as { sale_fee_amount?: number; sale_fee_details?: { percentage_fee?: number; fixed_fee?: number; meli_percentage_fee?: number; financing_add_on_fee?: number } } | null;
    const total = Number(x?.sale_fee_amount), pct = Number(x?.sale_fee_details?.percentage_fee), fijo = Number(x?.sale_fee_details?.fixed_fee ?? 0);
    // Sin el cargo real no se calcula nada: mejor avisar que inventar un precio.
    if (!Number.isFinite(total) || !Number.isFinite(pct)) throw new Error("Mercado Libre no informó cuánto cobra por esta venta; probá de nuevo.");
    const c = { pct, fijo: Number.isFinite(fijo) ? fijo : 0, total, cuotas: cargoPorCuotas(p, x?.sale_fee_details) };
    if (cargosGuardados.size > 5000) cargosGuardados.clear();
    cargosGuardados.set(k, c);
    return c;
  };
}

type EnvioQ = { itemId: string } | { dims: string; precio: number; tipo: string };

/** Lo que paga el vendedor por el envío cuando es a su cargo (pesos). null si ML no lo informa. */
export async function envioVendedor(token: string, mlUserId: number, q: EnvioQ): Promise<number | null> {
  return (await envioDetalle(token, mlUserId, q))?.costo ?? null;
}

/** Igual que envioVendedor, con el peso que factura ML (el mayor entre el real y el volumétrico). */
export async function envioDetalle(token: string, mlUserId: number, q: EnvioQ): Promise<{ costo: number; facturable_g: number | null } | null> {
  const intentos = "itemId" in q ? [`item_id=${q.itemId}`]
    : ["cross_docking", "xd_drop_off", "drop_off"].map((l) => `dimensions=${q.dims}&item_price=${Math.max(ENVIO_GRATIS_DESDE, Math.round(q.precio))}&listing_type_id=${q.tipo}&mode=me2&condition=new&logistic_type=${l}&verbose=true`);
  for (const p of intentos) {
    const r = await mlGet<{ coverage?: { all_country?: { list_cost?: number; billable_weight?: number } } }>(token, `/users/${mlUserId}/shipping_options/free?${p}`);
    if (r.status === 429) throw new LimiteML("Mercado Libre pidió ir más despacio.");
    const v = Number(r.body?.coverage?.all_country?.list_cost), f = Number(r.body?.coverage?.all_country?.billable_weight);
    if (Number.isFinite(v) && v > 0) return { costo: v, facturable_g: Number.isFinite(f) && f > 0 ? f : null };
  }
  return null;
}

let muestrasGuardadas: { m: MuestraEnvio[]; hasta: number } | null = null;

/** Envíos ya medidos por Mercado Libre en las publicaciones analizadas (peso facturable → costo), para estimar. */
async function muestrasDeEnvio(): Promise<MuestraEnvio[]> {
  if (muestrasGuardadas && muestrasGuardadas.hasta > Date.now()) return muestrasGuardadas.m;
  const { data } = await supabase.from("rev_precios_analisis").select("paquete, envio_si_paga").not("envio_si_paga", "is", null).not("paquete", "is", null).limit(4000);
  const m = ((data ?? []) as { paquete: { facturable_g?: number | null } | null; envio_si_paga: number }[])
    .map((r) => ({ g: Number(r.paquete?.facturable_g), envio: Number(r.envio_si_paga) })).filter((x) => x.g > 0 && x.envio > 0);
  muestrasGuardadas = { m, hasta: Date.now() + 3600_000 };
  return m;
}

/** Envío que paga el vendedor: el que informa Mercado Libre y, si no informa nada, una ESTIMACIÓN por peso (`estimado: true`). */
export async function envioConEstimado(token: string, mlUserId: number, q: { dims: string; precio: number; tipo: string }): Promise<{ costo: number; estimado: boolean } | null> {
  const real = await envioVendedor(token, mlUserId, q);
  if (real != null) return { costo: real, estimado: false };
  const est = estimarEnvio(pesoFacturableG(q.dims), await muestrasDeEnvio());
  return est != null ? { costo: est, estimado: true } : null;
}

// ───────────────────────── precio de Pret a Home (lista y final) ─────────────────────────
let tokenPretGuardado: { t: string; hasta: number } | null = null;
const finalPret = new Map<string, { v: number; hasta: number }>();

/** Precio de lista de Pret (el de la publicación) y precio FINAL (con la promoción vigente) para un producto: el más bajo
 *  de sus publicaciones. Se comparan contra el final porque es lo que ve el cliente. */
export async function preciosPret(skus: string[]): Promise<{ lista: number | null; final: number | null }> {
  if (!skus.length) return { lista: null, final: null };
  const { data } = await supabase.from("rev_pret_publicaciones").select("ml_item_id,precio").in("sku", skus).not("precio", "is", null).order("precio").limit(3);
  const pubs = (data ?? []) as { ml_item_id: string; precio: number }[];
  if (!pubs.length) return { lista: null, final: null };
  const ahora = Date.now();
  if (!tokenPretGuardado || tokenPretGuardado.hasta < ahora) tokenPretGuardado = { t: await tokenPret(), hasta: ahora + 5 * 60_000 };
  let final: number | null = null;
  for (const p of pubs) {
    let v = finalPret.get(p.ml_item_id);
    if (!v || v.hasta < ahora) {
      const r = await mlGet<{ amount?: number }>(tokenPretGuardado.t, `/items/${p.ml_item_id}/sale_price?context=channel_marketplace`);
      if (r.status === 429) throw new LimiteML("Mercado Libre pidió ir más despacio.");
      v = { v: Number(r.body?.amount) > 0 ? Number(r.body!.amount) : Number(p.precio), hasta: ahora + 30 * 60_000 };
      if (finalPret.size > 5000) finalPret.clear();
      finalPret.set(p.ml_item_id, v);
    }
    final = final == null ? v.v : Math.min(final, v.v);
  }
  return { lista: Math.min(...pubs.map((p) => Number(p.precio))), final };
}

// ───────────────────────── análisis de una publicación ─────────────────────────
interface ItemVivo {
  status?: string; price?: number; category_id?: string; listing_type_id?: string; title?: string; permalink?: string; catalog_listing?: boolean;
  tags?: string[]; shipping?: { free_shipping?: boolean }; attributes?: { id: string; value_name?: string | null }[]; variations?: { id: number }[];
}

async function mayoristaDe(skus: string[], revId: number): Promise<number | null> {
  const { data } = await supabase.from("rev_catalogo_info").select("sku,costo").in("sku", skus);
  // Publicación con varios colores y un solo precio: se toma el precio mayorista más alto.
  const precios = await Promise.all(((data ?? []) as { sku: string; costo: number | null }[]).map(async (x) => {
    const { data: m, error } = await supabase.rpc("rev_precio_mayorista_sku", { p_sku: x.sku, p_costo: x.costo, p_rev: revId });
    if (error) throw new Error(error.message);
    return Number(m) || 0;
  }));
  const mayor = Math.max(0, ...precios);
  return mayor > 0 ? mayor : null;
}

/** El envío de una publicación activa a otro precio (ver envioDePublicacion en precios.ts). */
const otroPrecio = (token: string, mlUserId: number, envioHoy: number, precioHoy: number, dims: string, tipo: string) =>
  envioDePublicacion(envioHoy, precioHoy, (p) => envioVendedor(token, mlUserId, { dims, precio: p, tipo }));

/** Analiza una publicación con lo que hay HOY en Mercado Libre y guarda el resultado. Devuelve la fila guardada, o null
 *  si ya no está activa (queda guardada con su estado real, fuera del panel) o si alcanzó con verificarla (`atajo`).
 *  Con `atajo` (la corrida de cada minuto): si nada de lo que alimenta la cuenta cambió desde el último cálculo completo
 *  (ver huellaAnalisis), solo se anota que se verificó; así se evitan las ~20–40 consultas a ML del cálculo completo. */
export async function analizar(rev: Revendedor, token: string, itemId: string, impPct: number, opts: { atajo?: boolean; contar?: { verificadas: number } } = {}): Promise<Record<string, unknown> | null> {
  const ahora = new Date().toISOString();
  const guardar = async (f: Record<string, unknown>) => {
    const fila = { revendedor_id: rev.id, ml_item_id: itemId, calculado_at: ahora, ...f };
    const { error } = await supabase.from("rev_precios_analisis").upsert(fila, { onConflict: "revendedor_id,ml_item_id" });
    if (error) throw new Error(error.message);
    return fila;
  };
  const { data: pubs } = await supabase.from("rev_publicaciones").select("sku").eq("revendedor_id", rev.id).eq("ml_item_id", itemId).not("sku", "is", null);
  const skus = [...new Set(((pubs ?? []) as { sku: string }[]).map((x) => x.sku))];
  const r = await mlGet<ItemVivo>(token, `/items/${itemId}?include_attributes=all`);
  if (r.status === 429) throw new LimiteML("Mercado Libre pidió ir más despacio.");
  const it = r.body;
  const vacio = { sku: skus[0] ?? null, estado_ml: it?.status ?? null, titulo: it?.title ?? null, pierde: false, bajo_pret: false, queda: null, opciones: [] };
  if (!it) return await guardar({ ...vacio, problema: `No se pudo leer en Mercado Libre (${r.status}).`, version: VERSION_ANALISIS, huella: null });
  // Ya no está activa en ML (pausada, en revisión, cerrada) aunque la vinculación todavía no se enteró: se guarda con su
  // estado real (el panel solo muestra las activas) en vez de borrarla. Antes se borraba y, como seguía «activa» en
  // rev_publicaciones, volvía a la cola cada minuto y el panel quedaba para siempre en «Todavía se están calculando»
  // (medido 10/12/2026: 4 de Florinda, 42 en total).
  if (it.status !== "active") { await guardar({ ...vacio, problema: null, version: VERSION_ANALISIS, huella: null }); return null; }
  const sp = await mlGet<{ amount?: number }>(token, `/items/${itemId}/sale_price?context=channel_marketplace`);
  if (sp.status === 429) throw new LimiteML("Mercado Libre pidió ir más despacio.");
  const precio = Number(sp.body?.amount) > 0 ? Number(sp.body!.amount) : Number(it.price);
  const envioGratis = it.shipping?.free_shipping === true;
  const dims = dimensiones(it.attributes);
  const campana = campanaCuotas(it.listing_type_id, it.tags);
  const { lista: pretLista, final: pretFinal } = await preciosPret(skus);
  const costo = skus.length ? await mayoristaDe(skus, rev.id) : null;
  const huella = huellaAnalisis({
    skus, precio, precioLista: Number(it.price), tipo: it.listing_type_id, categoria: it.category_id, envioGratis, campana, dims,
    pretLista, pretFinal, costo, impuestosPct: impPct, ganancia: GANANCIA_PANEL, version: VERSION_ANALISIS, margenes: MARGENES_PANEL,
  });
  if (opts.atajo) {
    const { data: prev } = await supabase.from("rev_precios_analisis").select("huella,completo_at,version,estado_ml")
      .eq("revendedor_id", rev.id).eq("ml_item_id", itemId).maybeSingle();
    if (prev?.estado_ml === "active" && alcanzaConVerificar(prev, huella, VERSION_ANALISIS)) {
      const { error } = await supabase.from("rev_precios_analisis").update({ calculado_at: ahora, titulo: it.title ?? null, permalink: it.permalink ?? null })
        .eq("revendedor_id", rev.id).eq("ml_item_id", itemId);
      if (error) throw new Error(error.message);
      if (opts.contar) opts.contar.verificadas++;
      return null;
    }
  }
  const pedirEnvio = async () => {
    let x = await envioDetalle(token, rev.ml_user_id, { itemId });
    if (x == null && dims) x = await envioDetalle(token, rev.ml_user_id, { dims, precio, tipo: it.listing_type_id! });
    return x;
  };
  let det = await pedirEnvio();
  const med = medidasNumeros(it.attributes);
  // Envío que se duplica de golpe para el mismo paquete: se repregunta y, si sigue, se usa el anterior hasta confirmarlo
  // (ver decidirEnvio en precios.ts). Solo con medidas: la duda se guarda dentro de `paquete`.
  let dudaEnvio: EnvioDudoso | null = null;
  if (med && det) {
    const { data: ant } = await supabase.from("rev_precios_analisis").select("envio_si_paga,paquete")
      .eq("revendedor_id", rev.id).eq("ml_item_id", itemId).maybeSingle();
    const pAnt = (ant?.paquete ?? null) as { facturable_g?: number | null; envio_dudoso?: EnvioDudoso | null } | null;
    const anterior = ant?.envio_si_paga == null ? null : Number(ant.envio_si_paga);
    if (envioSospechoso(det.costo, anterior, det.facturable_g, pAnt?.facturable_g)) {
      await new Promise((r) => setTimeout(r, 1500));
      det = (await pedirEnvio()) ?? det;
    }
    const dec = decidirEnvio({ nuevo: det.costo, anterior, gNuevo: det.facturable_g, gAnterior: pAnt?.facturable_g, dudaPrevia: pAnt?.envio_dudoso ?? null });
    if (dec.duda) console.warn(`envío en duda ${rev.id}/${itemId}: ML dice ${dec.duda.valor}, se usa ${dec.envio}`);
    det = { ...det, costo: dec.envio! };
    dudaEnvio = dec.duda;
  }
  const envio = det?.costo ?? null;
  const referencia = pretFinal ?? pretLista;   // el cliente de Pret paga el final
  const base = {
    ...vacio, tipo: it.listing_type_id, catalogo: it.catalog_listing === true, permalink: it.permalink ?? null, categoria: it.category_id,
    precio, precio_lista: Number(it.price), envio_gratis: envioGratis, envio_si_paga: envio, pret: pretLista, pret_final: pretFinal,
    bajo_pret: referencia != null && precio < referencia * LIMITE_BAJO_PRET, impuestos_pct: impPct, version: VERSION_ANALISIS,
    paquete: med ? { ...med, facturable_g: det?.facturable_g ?? null, ...(dudaEnvio ? { envio_dudoso: dudaEnvio } : {}) } : null,
    // Con el envío en duda no se da por completo: la próxima revisión (4 h) vuelve a preguntarle a ML.
    campana_cuotas: campana, ml_tags: it.tags ?? null, huella, completo_at: dudaEnvio ? null : ahora,
  };
  if (costo == null) return await guardar({ ...base, costo: null, cargo: null, cargo_cuotas: null, cargo_fijo: null, envio: null, impuestos: null, queda_pct: null, problema: "Sin costo cargado: no se puede saber si gana o pierde." });
  const d: Datos = { costo, impuestosPct: impPct, envio, ...(envio != null && dims ? { envioA: otroPrecio(token, rev.ml_user_id, envio, precio, dims, it.listing_type_id!) } : {}) };
  const cargos = cargosML(token, it.category_id!, it.listing_type_id!, campana);
  const paga = envioGratis || precio >= ENVIO_GRATIS_DESDE;
  const c = await cuenta(precio, d, cargos, paga);
  const ops = await opciones(precio, paga, referencia, GANANCIA_PANEL, d, cargos, MARGENES_PANEL);
  return await guardar({
    ...base, costo, cargo: c?.cargo ?? null, cargo_cuotas: c?.cuotas ?? null, cargo_fijo: c?.fijo ?? null, envio: c?.envio ?? null, impuestos: c?.impuestos ?? null, queda: c?.queda ?? null, queda_pct: c?.quedaPct ?? null,
    pierde: !!c && c.queda < 0, opciones: ops, problema: c ? null : "Mercado Libre no informó cuánto sale el envío: no se puede calcular.",
  });
}

/** Analiza las publicaciones más atrasadas (la llama la corrida de cada minuto, con el tiempo que le sobra). */
export async function analizarPendientes(presupuestoMs: number, maximo = 60): Promise<{ analizadas: number; verificadas: number; errores: number }> {
  const inicio = Date.now();
  const out = { analizadas: 0, verificadas: 0, errores: 0 };
  if (presupuestoMs < 5000) return out;
  const { data, error } = await supabase.rpc("rev_precios_pendientes", { p_horas: REVISAR_CADA_HORAS, p_limite: maximo });
  if (error) throw new Error(error.message);
  const pendientes = (data ?? []) as { revendedor_id: number; ml_item_id: string }[];
  if (!pendientes.length) return out;
  const imp = await impuestosPct();
  const cuentas = new Map<number, Promise<{ rev: Revendedor; token: string } | null>>();
  const cuentaDe = (id: number) => {
    if (!cuentas.has(id)) {
      cuentas.set(id, (async () => {
        const { data: r } = await supabase.from("rev_revendedores").select(COLUMNAS_REVENDEDOR).eq("id", id).maybeSingle();
        const token = r ? await tokenValido(supabase, r as Revendedor) : null;
        return r && token ? { rev: r as Revendedor, token } : null;
      })());
    }
    return cuentas.get(id)!;
  };
  let siguiente = 0, frenado = false;
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (!frenado && siguiente < pendientes.length && Date.now() - inicio < presupuestoMs) {
      const p = pendientes[siguiente++];
      const c = await cuentaDe(p.revendedor_id);
      try {
        if (!c) throw new Error("La cuenta de Mercado Libre no está conectada.");
        await analizar(c.rev, c.token, p.ml_item_id, imp, { atajo: true, contar: out });
        out.analizadas++;
      } catch (e) {
        if (e instanceof LimiteML) { frenado = true; break; }   // ML pidió frenar: se sigue en la próxima corrida
        out.errores++;
        // Queda anotado con la hora, así no se reintenta cada minuto la misma.
        await supabase.from("rev_precios_analisis").upsert({ revendedor_id: p.revendedor_id, ml_item_id: p.ml_item_id, calculado_at: new Date().toISOString(), problema: (e as Error).message.slice(0, 300), pierde: false, bajo_pret: false, version: VERSION_ANALISIS }, { onConflict: "revendedor_id,ml_item_id" });
      }
    }
  }));
  return out;
}

// ───────────────────────── panel ─────────────────────────
/** Filas de una pestaña. `revId` limita a un revendedor (lo que ve cada uno de lo suyo). */
/** `margen` = todas las activas (sección «Márgenes»), no solo las que pierden o están debajo de Pret. */
export async function listaPrecios(vista: "pierde" | "bajo" | "margen", revId: number | null) {
  const filas: Record<string, unknown>[] = [];
  for (let desde = 0;; desde += 1000) {
    let q = supabase.from("rev_precios_analisis").select("*").eq("estado_ml", "active");
    // «Precios bajos» (pierde): todo lo que deja menos de GANANCIA_PANEL % por venta, perdidas incluidas (pedido del
    // usuario, 10/12/2026; antes solo las que perdían plata). Sin cuenta calculada (queda_pct nulo) no entra.
    if (vista === "pierde") q = q.lt("queda_pct", GANANCIA_PANEL);
    else if (vista === "bajo") q = q.eq("bajo_pret", true);
    if (vista !== "pierde") q = q.eq("version", VERSION_ANALISIS);   // lo viejo se comparaba con el precio de lista: se espera al cálculo nuevo
    if (revId != null) q = q.eq("revendedor_id", revId);
    const { data, error } = await q.order("revendedor_id").order("ml_item_id").range(desde, desde + 999);
    if (error) throw new Error(error.message);
    filas.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  const contar = async (col: string) => {
    let q = supabase.from("rev_precios_analisis").select("ml_item_id", { count: "exact", head: true }).eq("estado_ml", "active");
    q = col === "pierde" ? q.lt("queda_pct", GANANCIA_PANEL) : q.eq(col, true);
    if (col === "bajo_pret") q = q.eq("version", VERSION_ANALISIS);
    if (revId != null) q = q.eq("revendedor_id", revId);
    return (await q).count ?? 0;
  };
  const [pierde, bajo, { data: avance, error }] = await Promise.all([contar("pierde"), contar("bajo_pret"), supabase.rpc("rev_precios_avance", { p_rev: revId })]);
  if (error) throw new Error(error.message);
  const skus = [...new Set(filas.map((f) => f.sku).filter(Boolean))] as string[];
  const titulos: Record<string, string> = {};
  for (let i = 0; i < skus.length; i += 200) {
    const { data } = await supabase.from("rev_catalogo_info").select("sku,titulo").in("sku", skus.slice(i, i + 200));
    for (const t of (data ?? []) as { sku: string; titulo: string }[]) titulos[t.sku] = t.titulo;
  }
  const { data: revs } = await supabase.from("rev_revendedores").select("id,nickname");
  const nombre = new Map(((revs ?? []) as { id: number; nickname: string | null }[]).map((r) => [r.id, r.nickname]));
  const extra = vista === "margen" ? await stockYVentas(revId) : null;
  return {
    filas: filas.map((f) => ({
      ...f, nombre: titulos[String(f.sku)] ?? f.titulo, revendedor: nombre.get(Number(f.revendedor_id)) ?? null,
      ...(extra ? { stock: extra.stock.get(`${f.revendedor_id}|${f.ml_item_id}`) ?? null, ventas_7d: extra.ventas.get(`${f.revendedor_id}|${f.ml_item_id}`) ?? 0 } : {}),
    })),
    totales: { pierde, bajo }, avance: Array.isArray(avance) ? avance[0] : avance, impuestos_pct: await impuestosPct(), ganancia: GANANCIA_PANEL,
  };
}

/** Para la sección «Márgenes»: el precio que deja `margen` % neto y su cuenta (cualquier margen, al momento). */
export async function precioPorMargen(revId: number, itemId: string, margen: number) {
  const base = await datosGuardados(revId, itemId);
  if (!base) return { cuenta: null };
  const p = await precioParaGanancia(margen, base.datos, base.cargos);
  return { cuenta: p != null ? await cuenta(p, base.datos, base.cargos) : null };
}

/** Sección «Márgenes»: stock que tiene hoy cada publicación en ML (el último que se le mandó, sumando sus variaciones) y
 *  unidades vendidas en los últimos 7 días (órdenes registradas, sin las canceladas). Clave `revendedor|publicación`. */
async function stockYVentas(revId: number | null): Promise<{ stock: Map<string, number>; ventas: Map<string, number> }> {
  const stock = new Map<string, number>(), ventas = new Map<string, number>();
  for (let desde = 0;; desde += 1000) {
    let q = supabase.from("rev_publicaciones").select("revendedor_id,ml_item_id,ultima_cantidad_enviada").eq("estado_ml", "active").not("sku", "is", null);
    if (revId != null) q = q.eq("revendedor_id", revId);
    const { data, error } = await q.order("id").range(desde, desde + 999);
    if (error) throw new Error(error.message);
    for (const p of (data ?? []) as { revendedor_id: number; ml_item_id: string; ultima_cantidad_enviada: number | null }[]) {
      if (p.ultima_cantidad_enviada == null) continue;
      const k = `${p.revendedor_id}|${p.ml_item_id}`;
      stock.set(k, (stock.get(k) ?? 0) + Number(p.ultima_cantidad_enviada));
    }
    if (!data || data.length < 1000) break;
  }
  const desdeFecha = new Date(Date.now() - 7 * 86400_000).toISOString();
  for (let desde = 0;; desde += 1000) {
    let q = supabase.from("rev_ordenes").select("revendedor_id,ml_item_id,cantidad").gte("creado_at", desdeFecha).neq("estado", "cancelada");
    if (revId != null) q = q.eq("revendedor_id", revId);
    const { data, error } = await q.order("id").range(desde, desde + 999);
    if (error) throw new Error(error.message);
    for (const o of (data ?? []) as { revendedor_id: number; ml_item_id: string; cantidad: number | null }[]) {
      const k = `${o.revendedor_id}|${o.ml_item_id}`;
      ventas.set(k, (ventas.get(k) ?? 0) + Number(o.cantidad ?? 0));
    }
    if (!data || data.length < 1000) break;
  }
  return { stock, ventas };
}

/** Cuánto quedaría con un precio escrito a mano. */
export async function probarPrecio(revId: number, itemId: string, precio: number) {
  const base = await datosGuardados(revId, itemId);
  return { cuenta: base ? await cuenta(Math.round(precio), base.datos, base.cargos) : null };
}

/** Costo, envío y cargos de una publicación ya analizada, para cuentas a otro precio sin volver a leerla entera. */
export async function datosGuardados(revId: number, itemId: string): Promise<{ datos: Datos; cargos: BuscarCargo; token: string; precio: number; envioGratis: boolean } | null> {
  const { data: f } = await supabase.from("rev_precios_analisis").select("categoria,tipo,costo,envio_si_paga,envio_gratis,precio,paquete,campana_cuotas").eq("revendedor_id", revId).eq("ml_item_id", itemId).maybeSingle();
  const { data: r } = await supabase.from("rev_revendedores").select(COLUMNAS_REVENDEDOR).eq("id", revId).maybeSingle();
  if (!f || !r || f.costo == null) return null;
  const token = await tokenValido(supabase, r as Revendedor);
  if (!token) return null;
  // Debajo de $33.000 se saca el envío gratis al aplicar: no se cuenta envío.
  const envio = f.envio_si_paga == null ? null : Number(f.envio_si_paga), q = f.paquete as { alto: number; ancho: number; largo: number; peso_g: number } | null;
  const datos: Datos = { costo: Number(f.costo), impuestosPct: await impuestosPct(), envio,
    ...(envio != null && q ? { envioA: otroPrecio(token, (r as Revendedor).ml_user_id, envio, Number(f.precio), `${q.alto}x${q.ancho}x${q.largo},${q.peso_g}`, f.tipo) } : {}) };
  return { datos, cargos: cargosML(token, f.categoria, f.tipo, f.campana_cuotas ?? null), token, precio: Number(f.precio), envioGratis: f.envio_gratis === true };
}

export interface ResultadoCambio { ml_item_id: string; revendedor_id: number; ok: boolean; error?: string; aviso?: string; fila?: Record<string, unknown> | null }

/** Cambia precios en Mercado Libre (lo pide una persona desde el panel). Controla cada publicación contra lo que hay hoy. */
export async function aplicarCambios(cambios: Cambio[], quien: string): Promise<{ resultados: ResultadoCambio[] }> {
  const imp = await impuestosPct();
  const resultados: ResultadoCambio[] = [];
  for (const c of cambios) {
    const anotar = async (x: Omit<ResultadoCambio, "ml_item_id" | "revendedor_id">) => {
      const { error } = await supabase.from("rev_precio_cambios").insert({
        revendedor_id: c.revendedor_id, ml_item_id: c.ml_item_id, precio_anterior: c.precio_actual, precio_nuevo: c.precio_nuevo, por: quien, ok: x.ok, detalle: x.error ?? x.aviso ?? null,
      });
      if (error) console.error(`rev_precio_cambios ${c.ml_item_id}: ${error.message}`);
      resultados.push({ ml_item_id: c.ml_item_id, revendedor_id: c.revendedor_id, ...x });
    };
    try {
      const { data: propias } = await supabase.from("rev_publicaciones").select("sku").eq("revendedor_id", c.revendedor_id).eq("ml_item_id", c.ml_item_id);
      if (!propias?.length) { await anotar({ ok: false, error: "Esa publicación no es de esa cuenta." }); continue; }
      const { data: r } = await supabase.from("rev_revendedores").select(COLUMNAS_REVENDEDOR).eq("id", c.revendedor_id).maybeSingle();
      const rev = r as Revendedor | null;
      const token = rev ? await tokenValido(supabase, rev) : null;
      if (!rev || !token) { await anotar({ ok: false, error: "La cuenta de Mercado Libre no está conectada." }); continue; }
      const hoy = (await mlGet<ItemVivo>(token, `/items/${c.ml_item_id}`)).body;
      if (!hoy) { await anotar({ ok: false, error: "No pude leer la publicación en Mercado Libre." }); continue; }
      const skus = (propias as { sku: string | null }[]).map((x) => x.sku).filter(Boolean) as string[];
      const { data: mins } = skus.length ? await supabase.from("rev_catalogo").select("precio_minimo").in("sku", skus).not("precio_minimo", "is", null) : { data: [] };
      const minimo = mins?.length ? Math.max(...mins.map((m) => Number(m.precio_minimo))) : null;
      const no = motivoNoAplicar(c, hoy, minimo);
      if (no) { await anotar({ ok: false, error: no }); continue; }
      const cuerpo = hoy.variations?.length ? { variations: hoy.variations.map((v) => ({ id: v.id, price: c.precio_nuevo })) } : { price: c.precio_nuevo };
      const put = await mlEnviar(token, "PUT", `/items/${c.ml_item_id}`, cuerpo);
      const errores = erroresML(put.status, put.body);
      if (put.status >= 300 || errores.length) { await anotar({ ok: false, error: "Mercado Libre no aceptó el precio: " + (errores.join(" · ") || `HTTP ${put.status}`) }); continue; }
      let aviso: string | undefined;
      // Debajo de $33.000 el envío no tiene por qué pagarlo el vendedor: si la publicación quedó con envío gratis, se saca.
      if (c.precio_nuevo < ENVIO_GRATIS_DESDE) {
        const despues = (await mlGet<ItemVivo>(token, `/items/${c.ml_item_id}`)).body;
        if (despues?.shipping?.free_shipping) {
          const s = await mlEnviar(token, "PUT", `/items/${c.ml_item_id}`, { shipping: { mode: "me2", local_pick_up: false, free_shipping: false } });
          const sigue = s.status >= 300 || (await mlGet<ItemVivo>(token, `/items/${c.ml_item_id}`)).body?.shipping?.free_shipping;
          if (sigue) aviso = "El precio cambió, pero la publicación sigue con envío gratis a tu cargo: revisala en Mercado Libre.";
        }
      }
      await supabase.from("rev_publicaciones").update({ precio: c.precio_nuevo }).eq("revendedor_id", c.revendedor_id).eq("ml_item_id", c.ml_item_id);
      let fila: Record<string, unknown> | null | undefined;
      try { fila = await analizar(rev, token, c.ml_item_id, imp); } catch { /* se vuelve a calcular en la próxima corrida */ }
      await anotar({ ok: true, aviso, fila });
    } catch (e) {
      await anotar({ ok: false, error: (e as Error).message });
      if (e instanceof LimiteML) break;
    }
  }
  return { resultados };
}
