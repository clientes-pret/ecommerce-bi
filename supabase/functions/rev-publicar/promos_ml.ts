// Sección «Promociones» de revendedores: lo que habla con Mercado Libre y con la base.
// Revisión de fondo (cada 6 h por publicación, dentro de la corrida de cada minuto), lista para la pantalla,
// configuración, y entrar / salir de una promoción (a mano o por el automático). Reglas en promos.ts.
import { COLUMNAS_REVENDEDOR, ML_API, mlGet, type Revendedor, tokenValido, USER_AGENT } from "../_shared/rev_ml.ts";
import { LimiteML, mlEnviar, supabase } from "./nucleo.ts";
import { cuenta } from "./precios.ts";
import { datosGuardados } from "./precios_ml.ts";
import {
  aporteML, claveDe, type Config, conStock, cuerpoEntrar, decidir, deduplicar, estadoDe, participa, POR_AUTO, precioDe, precioLealtad, type PromoML,
  rangoDeError, REVISAR_PROMOS_HORAS, SE_PUEDE_ENTRAR, stockRelampago, type UltimaAccion,
} from "./promos.ts";

const r2 = (n: number) => Math.round(n * 100) / 100;

interface FilaGuardada {
  revendedor_id: number; ml_item_id: string; clave: string; tipo: string; promotion_id: string | null; offer_id: string | null;
  nombre: string | null; estado: string | null; inicio: string | null; fin: string | null; precio_actual: number | null;
  precio_promo: number | null; precio_lealtad?: number | null; recibe?: number | null; margen_general?: number | null; precio_min: number | null; precio_max: number | null; aporte_ml: number | null; queda: number | null;
  margen_pct: number | null; stock_min: number | null; stock_max: number | null; problema: string | null;
}

async function configDe(revId: number): Promise<Config | null> {
  const { data } = await supabase.from("rev_promo_config").select("margen_min,auto,relampago,relampago_fijo").eq("revendedor_id", revId).maybeSingle();
  return data ? { margen_min: Number(data.margen_min), auto: data.auto === true, relampago: data.relampago, relampago_fijo: data.relampago_fijo } : null;
}

/** Stock que tiene hoy la publicación en ML (lo último que le mandamos, sumando variaciones). */
async function stockDe(revId: number, itemId: string): Promise<number | null> {
  const { data } = await supabase.from("rev_publicaciones").select("ultima_cantidad_enviada").eq("revendedor_id", revId).eq("ml_item_id", itemId);
  const v = (data ?? []).map((x) => x.ultima_cantidad_enviada).filter((x) => x != null) as number[];
  return v.length ? v.reduce((a, b) => a + Number(b), 0) : null;
}

/** Lee las promociones de una publicación en ML, calcula cuánto queda con cada una y las guarda (borra las que ya no están). */
export async function revisarItem(revId: number, itemId: string): Promise<FilaGuardada[]> {
  const ahora = new Date().toISOString();
  const base = await datosGuardados(revId, itemId);
  if (!base) {
    await supabase.from("rev_promo_items").upsert({ revendedor_id: revId, ml_item_id: itemId, revisado_at: ahora, error: "Todavía no tiene el cálculo de precios (costo y envío)." });
    return [];
  }
  const r = await mlGet<PromoML[]>(base.token, `/seller-promotions/items/${itemId}?app_version=v2`);
  if (r.status === 429) throw new LimiteML("Mercado Libre pidió ir más despacio.");
  if (!r.body && r.status !== 404) throw new Error(`Mercado Libre no devolvió las promociones (HTTP ${r.status}).`);
  const promos = deduplicar(Array.isArray(r.body) ? r.body : []);
  const filas: FilaGuardada[] = [];
  for (const p of promos) {
    const precio = precioDe(p, base.precio), aporte = aporteML(p, base.precio);
    let queda: number | null = null, margen: number | null = null, general: number | null = null, recibe: number | null = null, problema: string | null = null;
    const lealtad = precioLealtad(p.type, precio, p.min_discounted_price ?? null);
    if (precio == null) problema = "Mercado Libre no informó un precio válido para esta promoción.";
    else {
      // Con envío gratis la publicación lo sigue pagando aunque la promoción la deje debajo de $ 33.000.
      const c = await cuenta(precio, base.datos, base.cargos, base.envioGratis ? true : undefined);
      if (!c) problema = "No se pudo calcular el envío.";
      else {
        queda = r2(c.queda + aporte); margen = r2(queda / precio * 100);
        // «Recibís» como lo muestra ML: precio − comisión y cargos − envío (+ lo que pone ML), antes de impuestos y costo.
        recibe = r2(precio - c.cargo - c.envio + aporte);
      }
      // En campañas, los compradores con Mercado Puntos alto pagan el precio de lealtad: se califica con ese (el peor caso).
      if (c && lealtad) {
        const cl = await cuenta(lealtad, base.datos, base.cargos, base.envioGratis ? true : undefined);
        general = margen;
        if (!cl) { problema = "No se pudo calcular el envío."; queda = margen = null; }
        else { queda = r2(cl.queda + aporte); margen = r2(queda / lealtad * 100); }
      }
    }
    filas.push({
      revendedor_id: revId, ml_item_id: itemId, clave: claveDe(p), tipo: p.type, promotion_id: p.id ?? null, offer_id: p.offer_id ?? p.ref_id ?? null,
      nombre: p.name ?? null, estado: estadoDe(p), inicio: p.start_date ?? null, fin: p.finish_date ?? null, precio_actual: p.original_price && p.original_price > 0 ? p.original_price : base.precio,
      precio_promo: precio, precio_lealtad: lealtad, recibe, margen_general: general, precio_min: p.min_discounted_price ?? null, precio_max: p.max_discounted_price ?? null, aporte_ml: aporte || null,
      queda, margen_pct: margen, stock_min: p.stock?.min ?? null, stock_max: p.stock?.max ?? null, problema,
    });
    (filas[filas.length - 1] as unknown as Record<string, unknown>).crudo = p;
  }
  if (filas.length) {
    const { error } = await supabase.from("rev_promos").upsert(filas.map((f) => ({ ...f, visto_at: ahora })), { onConflict: "revendedor_id,ml_item_id,clave" });
    if (error) throw new Error(`rev_promos: ${error.message}`);
  }
  let borrar = supabase.from("rev_promos").delete().eq("revendedor_id", revId).eq("ml_item_id", itemId);
  if (filas.length) borrar = borrar.lt("visto_at", ahora);
  await borrar;
  await supabase.from("rev_promo_items").upsert({ revendedor_id: revId, ml_item_id: itemId, revisado_at: ahora, error: null });
  return filas;
}

async function ultimasAcciones(revId: number, itemId: string): Promise<Map<string, UltimaAccion>> {
  const { data } = await supabase.from("rev_promo_acciones").select("clave,accion,por,ok").eq("revendedor_id", revId).eq("ml_item_id", itemId).order("creado_at", { ascending: false }).limit(50);
  const m = new Map<string, UltimaAccion>();
  for (const a of (data ?? []) as (UltimaAccion & { clave: string })[]) if (!m.has(a.clave)) m.set(a.clave, a);
  return m;
}

const mensajeML = (b: unknown) => {
  const x = b as { message?: string; error?: string; cause?: { message?: string }[] } | null;
  return [x?.message, ...(x?.cause ?? []).map((c) => c?.message)].filter(Boolean).join(" · ") || x?.error || "Mercado Libre no lo aceptó.";
};

async function borrarML(token: string, path: string): Promise<{ status: number; body: unknown }> {
  const r = await fetch(`${ML_API}${path}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "User-Agent": USER_AGENT } });
  const t = await r.text();
  let body: unknown = null;
  try { body = t ? JSON.parse(t) : null; } catch { body = { message: t.slice(0, 300) }; }
  if (r.status === 429) throw new LimiteML("Mercado Libre pidió ir más despacio.");
  return { status: r.status, body };
}

/** Entra o sale de una promoción en ML y lo anota. `stock` solo para relámpago / oferta del día (si falta, sale de la config). */
async function actuar(revId: number, token: string, f: FilaGuardada, accion: "entrar" | "salir", por: string, cfg: Config | null, stock?: number | null): Promise<{ ok: boolean; error?: string }> {
  let res: { status: number; body: unknown }, stockUsado: number | null = null;
  if (accion === "entrar") {
    if (conStock(f.tipo)) {
      stockUsado = stock ?? stockRelampago(cfg?.relampago === "manual" || !cfg ? "minimo" : cfg.relampago, cfg?.relampago_fijo ?? null, f.stock_min, f.stock_max, await stockDe(revId, f.ml_item_id));
      if (!stockUsado) return { ok: false, error: "La publicación no tiene stock para la oferta." };
    }
    const ruta = `/seller-promotions/items/${f.ml_item_id}?app_version=v2`;
    res = await mlEnviar(token, "POST", ruta, cuerpoEntrar(f, f.precio_promo, stockUsado));
    // Relámpago: ML revela el rango de stock recién al rechazar; se reintenta una vez dentro de ese rango.
    const rango = conStock(f.tipo) && res.status === 400 ? rangoDeError(mensajeML(res.body)) : null;
    if (rango && stockUsado != null) {
      const otro = Math.min(Math.max(stockUsado, rango.min), rango.max);
      if (otro !== stockUsado && otro > 0) { stockUsado = otro; res = await mlEnviar(token, "POST", ruta, cuerpoEntrar(f, f.precio_promo, stockUsado)); }
    }
  } else {
    const q = new URLSearchParams({ promotion_type: f.tipo, app_version: "v2" });
    if (f.promotion_id) q.set("promotion_id", f.promotion_id);
    else if (f.offer_id) q.set("offer_id", f.offer_id);
    res = await borrarML(token, `/seller-promotions/items/${f.ml_item_id}?${q}`);
  }
  const ok = res.status >= 200 && res.status < 300, error = ok ? undefined : mensajeML(res.body);
  // Entró o salió: «Márgenes» y «Precios bajos» se recalculan en la próxima corrida con el precio nuevo, sin esperar 4 h.
  if (ok) await supabase.from("rev_precios_analisis").update({ calculado_at: "2000-01-01T00:00:00Z" }).eq("revendedor_id", revId).eq("ml_item_id", f.ml_item_id);
  await supabase.from("rev_promo_acciones").insert({
    revendedor_id: revId, ml_item_id: f.ml_item_id, clave: f.clave, tipo: f.tipo, accion, precio: f.precio_promo, stock: stockUsado,
    margen_pct: f.margen_pct, por, ok, detalle: error ? `HTTP ${res.status}: ${error}`.slice(0, 500) : null,
  });
  return ok ? { ok } : { ok, error };
}

/** Corrida de fondo: revisa las publicaciones pendientes (cada 6 h) y, con el automático prendido, entra / sale. */
export async function revisarPromos(presupuestoMs: number, maximo = 40): Promise<{ revisadas: number; entradas: number; salidas: number; errores: number }> {
  const inicio = Date.now(), out = { revisadas: 0, entradas: 0, salidas: 0, errores: 0 };
  if (presupuestoMs < 5000) return out;
  const { data, error } = await supabase.rpc("rev_promos_pendientes", { p_horas: REVISAR_PROMOS_HORAS, p_limite: maximo });
  if (error) throw new Error(error.message);
  const configs = new Map<number, Config | null>(), tokens = new Map<number, string | null>();
  for (const p of (data ?? []) as { revendedor_id: number; ml_item_id: string }[]) {
    if (Date.now() - inicio > presupuestoMs) break;
    try {
      const filas = await revisarItem(p.revendedor_id, p.ml_item_id);
      out.revisadas++;
      if (!configs.has(p.revendedor_id)) configs.set(p.revendedor_id, await configDe(p.revendedor_id));
      const cfg = configs.get(p.revendedor_id);
      if (!cfg?.auto || !filas.length) continue;
      const ultimas = await ultimasAcciones(p.revendedor_id, p.ml_item_id);
      for (const f of filas) {
        const que = decidir(f, cfg, ultimas.get(f.clave) ?? null);
        if (!que) continue;
        if (!tokens.has(p.revendedor_id)) {
          const { data: r } = await supabase.from("rev_revendedores").select(COLUMNAS_REVENDEDOR).eq("id", p.revendedor_id).maybeSingle();
          tokens.set(p.revendedor_id, r ? await tokenValido(supabase, r as Revendedor) : null);
        }
        const token = tokens.get(p.revendedor_id);
        if (!token) break;
        const r = await actuar(p.revendedor_id, token, f, que, POR_AUTO, cfg);
        if (r.ok) que === "entrar" ? out.entradas++ : out.salidas++;
        else out.errores++;
      }
      if (out.entradas + out.salidas) await revisarItem(p.revendedor_id, p.ml_item_id);
    } catch (e) {
      if (e instanceof LimiteML) break;
      out.errores++;
      await supabase.from("rev_promo_items").upsert({ revendedor_id: p.revendedor_id, ml_item_id: p.ml_item_id, revisado_at: new Date().toISOString(), error: (e as Error).message.slice(0, 300) });
    }
  }
  return out;
}

async function leerTodo<T>(armar: (desde: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let desde = 0;; desde += 1000) {
    const { data, error } = await armar(desde);
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as T[]));
    if (!data || (data as unknown[]).length < 1000) break;
  }
  return out;
}

/** Lo que muestra la pantalla: promociones de las publicaciones activas del revendedor, con su cuenta, y la configuración. */
export async function listaPromos(revId: number) {
  const [filas, analisis, pubs, revisados, cfg, acciones, habilitados] = await Promise.all([
    leerTodo<FilaGuardada>((d) => supabase.from("rev_promos").select("ml_item_id,clave,tipo,nombre,estado,inicio,fin,precio_actual,precio_promo,precio_lealtad,recibe,margen_general,precio_min,precio_max,aporte_ml,queda,margen_pct,stock_min,stock_max,problema,visto_at").eq("revendedor_id", revId).order("ml_item_id").order("clave").range(d, d + 999)),
    leerTodo<{ ml_item_id: string; titulo: string | null; permalink: string | null; sku: string | null }>((d) => supabase.from("rev_precios_analisis").select("ml_item_id,titulo,permalink,sku").eq("revendedor_id", revId).order("ml_item_id").range(d, d + 999)),
    leerTodo<{ ml_item_id: string; ultima_cantidad_enviada: number | null }>((d) => supabase.from("rev_publicaciones").select("ml_item_id,ultima_cantidad_enviada").eq("revendedor_id", revId).eq("estado_ml", "active").not("sku", "is", null).order("id").range(d, d + 999)),
    leerTodo<{ ml_item_id: string; revisado_at: string; error: string | null }>((d) => supabase.from("rev_promo_items").select("ml_item_id,revisado_at,error").eq("revendedor_id", revId).order("ml_item_id").range(d, d + 999)),
    configDe(revId),
    supabase.from("rev_promo_acciones").select("ml_item_id,clave,tipo,accion,precio,stock,margen_pct,por,ok,detalle,creado_at").eq("revendedor_id", revId).order("creado_at", { ascending: false }).limit(40),
    supabase.from("rev_promo_config").select("revendedor_id,rev_revendedores(nickname)"),
  ]);
  const activos = new Map<string, number | null>();
  for (const p of pubs) activos.set(p.ml_item_id, p.ultima_cantidad_enviada == null ? (activos.get(p.ml_item_id) ?? null) : (activos.get(p.ml_item_id) ?? 0) + Number(p.ultima_cantidad_enviada));
  const info = new Map(analisis.map((a) => [a.ml_item_id, a]));
  const ultima = new Map<string, Record<string, unknown>>();
  for (const a of (acciones.data ?? []) as Record<string, unknown>[]) { const k = `${a.ml_item_id}|${a.clave}`; if (!ultima.has(k)) ultima.set(k, a); }
  const vistos = revisados.filter((r) => activos.has(r.ml_item_id));
  return {
    config: cfg,
    filas: filas.filter((f) => activos.has(f.ml_item_id)).map((f) => ({
      ...f, titulo: info.get(f.ml_item_id)?.titulo ?? null, permalink: info.get(f.ml_item_id)?.permalink ?? null, sku: info.get(f.ml_item_id)?.sku ?? null,
      stock: activos.get(f.ml_item_id) ?? null, se_puede_entrar: SE_PUEDE_ENTRAR.has(f.tipo), participa: participa(f.estado), ultima_accion: ultima.get(`${f.ml_item_id}|${f.clave}`) ?? null,
    })),
    avance: { total: activos.size, revisadas: vistos.length, con_error: vistos.filter((r) => r.error).length, ultimo: vistos.reduce((m, r) => (r.revisado_at > m ? r.revisado_at : m), "") || null },
    acciones: acciones.data ?? [],
    revendedores: ((habilitados.data ?? []) as unknown as { revendedor_id: number; rev_revendedores: { nickname: string | null } | null }[]).map((h) => ({ id: h.revendedor_id, nickname: h.rev_revendedores?.nickname ?? String(h.revendedor_id) })),
  };
}

export async function guardarConfig(revId: number, cfg: Config, por: string) {
  const { error } = await supabase.from("rev_promo_config").upsert({ revendedor_id: revId, ...cfg, actualizado_at: new Date().toISOString(), actualizado_por: por });
  if (error) throw new Error(error.message);
  return { ok: true, config: cfg };
}

/** Entrar / salir a mano: relee las promociones de esa publicación en ML antes de actuar (pueden haber cambiado). */
export async function moverManual(revId: number, itemId: string, clave: string, accion: "entrar" | "salir", por: string, stock: number | null) {
  const { data: r } = await supabase.from("rev_revendedores").select(COLUMNAS_REVENDEDOR).eq("id", revId).maybeSingle();
  const token = r ? await tokenValido(supabase, r as Revendedor) : null;
  if (!token) return { ok: false, error: "La cuenta de Mercado Libre no está conectada." };
  const filas = await revisarItem(revId, itemId);
  const f = filas.find((x) => x.clave === clave);
  if (!f) return { ok: false, error: "Esa promoción ya no está disponible para esta publicación.", filas };
  if (accion === "entrar" && participa(f.estado)) return { ok: true, aviso: "Ya estaba participando.", filas };
  if (accion === "entrar" && (f.estado !== "candidate" || !SE_PUEDE_ENTRAR.has(f.tipo))) return { ok: false, error: "A esta promoción no se puede sumar desde acá.", filas };
  if (accion === "entrar" && f.precio_promo == null) return { ok: false, error: f.problema ?? "No hay precio para esta promoción.", filas };
  if (accion === "salir" && !participa(f.estado)) return { ok: true, aviso: "Ya no estaba participando.", filas };
  const res = await actuar(revId, token, f, accion, por, await configDe(revId), stock);
  return { ...res, filas: await revisarItem(revId, itemId) };
}
