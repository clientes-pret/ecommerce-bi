// supabase/functions/rev-publicar/nucleo.ts
//
// Núcleo de "Publicar en mi cuenta" (lo usan las rutas de index.ts y el proceso de la cola de publicación masiva).
//   - LEE la publicación de Pret con la conexión propia de solo lectura (fila 'pausado' de rev_revendedores; no es la de
//     producción de armado-api). En la cuenta de Pret no escribe nada.
//   - ESCRIBE en Mercado Libre SOLO en la cuenta del revendedor, y en la base solo en rev_publicaciones / rev_publicar_cola.
//   - No toca Ecomm-App.

import { createClient, type SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { COLUMNAS_REVENDEDOR, ML_API, mlGet, type Revendedor, tokenValido, USER_AGENT } from "../_shared/rev_ml.ts";
import { sinFotosDeMarca } from "../_shared/fotos_marca.ts";
import {
  claveCondicion, claveResultado, COMISION_ML_ESTIMADA, colorDe, condicionDeItem, minutosDePausa, RITMO, erroresML, esMarcaPropia, estadoFinal, type ItemML, limpiarDescripcion, marcaDe, puedePublicar,
  type Atributo, atributosMedidas, conMedidas, faltanMedidas, MAX_RECARGO_CUOTAS, medidasPaquete, type OpcionesMasivas, payloadCatalogo, payloadTradicional, precioPorRegla, precioPorTipo, RECARGO_CUOTAS_ESTIMADO, skuDe, type TipoVenta,
  type VariacionML,
} from "./logic.ts";
import { convieneBajar, type Datos, dimensiones, ENVIO_GRATIS_DESDE, envioSegunPrecio, precioParaGanancia } from "./precios.ts";
import { cargosML, envioConEstimado, envioVendedor, impuestosPct } from "./precios_ml.ts";
import { agregarEmpresa, combinarFotos, type ConfiguracionRev } from "./configuracion.ts";
import { conGtin, esGtinRepetido, esGtinRequerido, generarGtin, sinGtin } from "./gtin.ts";
import { atributosInvalidos, sinValorViejo } from "./atributos.ts";

/** Stock que se ofrece: stock de Ecomm-App − colchón, nunca negativo (misma cuenta que rev-sync y que rev_ofrecido_de). */
const stockOfrecido = (stock: number, colchon: number) =>
  Number.isFinite(stock) && Number.isFinite(colchon) ? Math.max(0, Math.floor(stock) - Math.max(0, Math.floor(colchon))) : 0;

export const URL_SB = Deno.env.get("SUPABASE_URL")!;
export const ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
export const supabase = createClient(URL_SB, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const PRET_ML_USER = 1255615205;

export type Json = Record<string, unknown>;
export class ErrorUsuario extends Error {} // mensaje para mostrarle tal cual al revendedor
/** ML pidió frenar (429) aunque se reintentó con espera: hay que cortar y seguir más tarde. */
export class LimiteML extends Error {}
/** Se llegó al cupo de publicaciones de esta corrida: se sigue en la próxima (cada minuto). */
export class PausaRitmo extends Error {}
const dormirMs = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const conAzar = (ms: number) => ms + Math.floor(Math.random() * ms * 0.5); // jitter, como pide ML

export async function tokenPret(): Promise<string> {
  const { data } = await supabase.from("rev_revendedores").select(COLUMNAS_REVENDEDOR).eq("ml_user_id", PRET_ML_USER).maybeSingle();
  if (!data || (data as Revendedor).estado !== "pausado") throw new Error("La conexión de solo lectura con la cuenta de Pret a Home no está disponible.");
  const t = await tokenValido(supabase, data as Revendedor);
  if (!t) throw new Error("No pude renovar la conexión de solo lectura con la cuenta de Pret a Home.");
  return t;
}

export async function mlEnviar(token: string, method: "POST" | "PUT", path: string, body: unknown): Promise<{ status: number; body: unknown }> {
  for (let intento = 0; intento < 3; intento++) {
    const r = await fetch(`${ML_API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json", "User-Agent": USER_AGENT },
      body: JSON.stringify(body),
    });
    const texto = await r.text();
    let cuerpo: unknown = null;
    try { cuerpo = texto ? JSON.parse(texto) : null; } catch { cuerpo = { message: texto.slice(0, 300) }; }
    if ((r.status === 429 || r.status >= 500) && intento < 2) { await dormirMs(conAzar(2000 * 2 ** intento)); continue; }
    if (r.status === 429) throw new LimiteML("Mercado Libre pidió ir más despacio.");
    return { status: r.status, body: cuerpo };
  }
  return { status: 0, body: null };
}

// ───────────────────────── datos ─────────────────────────
export interface FilaPret { ml_item_id: string; ml_variation_id: number; sku: string; tipo: string; catalog_product_id: string | null; vendidas: number | null; permalink: string | null; precio: number | null; marca: string | null }

export async function publicacionesPret(skus: string[]): Promise<FilaPret[]> {
  const out: FilaPret[] = [];
  for (let i = 0; i < skus.length; i += 200) {
    const { data, error } = await supabase.from("rev_pret_publicaciones")
      .select("ml_item_id,ml_variation_id,sku,tipo,catalog_product_id,vendidas,permalink,precio,marca").in("sku", skus.slice(i, i + 200))
      .order("vendidas", { ascending: false, nullsFirst: false }).order("ml_item_id").order("ml_variation_id");
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as FilaPret[]));
  }
  return out;
}

/** % estimado que se quedan ML + impuestos (rev_config 'comision_ml_estimada'; si no está, 30). */
export async function comisionMLEstimada(): Promise<number> {
  const { data } = await supabase.from("rev_config").select("valor").eq("clave", "comision_ml_estimada").maybeSingle();
  const v = Number(data?.valor);
  return Number.isFinite(v) && v >= 0 && v < 90 ? v : COMISION_ML_ESTIMADA;
}

/** % que ML cobra de más en Premium (rev_config 'recargo_cuotas'; si no está, el medido: 13). Es el valor inicial del
 *  campo "Recargo por cuotas"; el revendedor lo puede cambiar al publicar. */
export async function recargoCuotasEstimado(): Promise<number> {
  const { data } = await supabase.from("rev_config").select("valor").eq("clave", "recargo_cuotas").maybeSingle();
  const v = Number(data?.valor);
  return data && Number.isFinite(v) && v >= 0 && v <= MAX_RECARGO_CUOTAS ? v : RECARGO_CUOTAS_ESTIMADO;
}

export const CATALOGO_PRET_NO = "Los productos de marca Pret a Home no se pueden sumar al catálogo: publicalos como tradicional.";

export async function marcasPropias(): Promise<string[]> {
  const { data } = await supabase.from("rev_config").select("valor").eq("clave", "marcas_propias").maybeSingle();
  return Array.isArray(data?.valor) ? (data!.valor as unknown[]).map(String) : [];
}

/** Lo que ve el revendedor de cada SKU (costo mayorista, mínimo, stock), con SU sesión: misma regla que el catálogo. */
export async function detalleCatalogo(jwt: string, skus: string[]): Promise<Map<string, Json>> {
  const cli: SupabaseClient = createClient(URL_SB, ANON || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { global: { headers: { Authorization: `Bearer ${jwt}` } } });
  const { data, error } = await cli.rpc("rev_catalogo_detalle", { p_skus: skus });
  if (error) throw new Error(error.message);
  return new Map((data as Json[]).map((d) => [String(d.sku), d]));
}

/** ¿Esta cuenta puede publicar? (regla en logic.ts:puedePublicar). */
export async function cuentaPuedePublicar(rev: Revendedor): Promise<boolean> {
  const { data, error } = await supabase.from("rev_revendedores").select("solo_publicaciones").eq("id", rev.id).maybeSingle();
  if (error) throw new Error(error.message); // la cola reintenta: no dar la cuenta por desconectada por un error pasajero
  return puedePublicar(rev.estado, data?.solo_publicaciones);
}

/** Datos de negocio de cada SKU para UN revendedor, leídos por el servicio: catálogo habilitado, mínimo, stock que se le
 *  ofrece (stock de Ecomm-App − su colchón) y su costo mayorista (con el margen
 *  propio del producto si tiene; si no, el del revendedor). Colchón y margen son por revendedor
 *  desde el 19/11/2026; si no tiene propios, los generales. */
export async function datosSkus(skus: string[], conCosto: boolean, revId: number) {
  const [{ data: cat }, { data: stock }, { data: info }, { data: colchonRev }] = await Promise.all([
    supabase.from("rev_catalogo").select("sku,habilitado,precio_minimo,colchon_override").in("sku", skus),
    supabase.from("rev_stock_ofrecido").select("sku,stock_ecomm").in("sku", skus),
    conCosto ? supabase.from("rev_catalogo_info").select("sku,costo").in("sku", skus) : Promise.resolve({ data: [] as { sku: string; costo: number }[] }),
    supabase.rpc("rev_colchon_de", { p_rev: revId }),
  ]);
  const costo = new Map<string, number | null>();
  for (const r of (info ?? []) as { sku: string; costo: number | null }[]) {
    const { data } = await supabase.rpc("rev_precio_mayorista_sku", { p_sku: r.sku, p_costo: r.costo, p_rev: revId });
    costo.set(r.sku, data == null ? null : Number(data));
  }
  const catPor = new Map((cat ?? []).map((c) => [c.sku as string, c as { habilitado: boolean; precio_minimo: number | null; colchon_override: number | null }]));
  const colchon = Number(colchonRev ?? 5);
  const stockPor = new Map((stock ?? []).map((s) => {
    const o = catPor.get(s.sku as string)?.colchon_override;
    return [s.sku as string, stockOfrecido(Number(s.stock_ecomm), o ?? colchon)];
  }));
  return {
    habilitado: (s: string) => !!catPor.get(s)?.habilitado,
    minimo: (s: string) => (catPor.get(s)?.precio_minimo != null ? Number(catPor.get(s)!.precio_minimo) : null),
    stock: (s: string) => stockPor.get(s) ?? 0,
    costo: (s: string) => costo.get(s) ?? null,
  };
}

export async function leerItemPret(token: string, id: string): Promise<ItemML> {
  const r = await mlGet<ItemML>(token, `/items/${id}?include_attributes=all`);
  if (!r.body) throw new Error(`No pude leer la publicación ${id} de Pret a Home (HTTP ${r.status}).`);
  return r.body;
}

/** Colores de una publicación: sus variaciones con SKU, o la publicación misma si no tiene variaciones. */
export function coloresDe(it: ItemML): { sku: string; color: string | null; variacion: VariacionML }[] {
  const vars = it.variations?.length ? it.variations
    : [{ id: 0, price: it.price, attributes: it.attributes, picture_ids: (it.pictures ?? []).map((p) => p.id), seller_custom_field: it.seller_custom_field }];
  return vars.map((v) => ({ sku: skuDe(v.attributes, v.seller_custom_field)!, color: colorDe(v), variacion: v })).filter((c) => c.sku);
}

// ───────────────────────── publicar un producto ─────────────────────────
export interface Resultado {
  sku: string; tipo: "tradicional" | "catalogo"; tipo_venta: TipoVenta; ok: boolean; ml_item_id?: string; permalink?: string; estado?: string;
  error?: string; aviso?: string; precio?: number;
  titulo?: string;          // cómo quedó el título en ML (lo arma ML a partir del nombre que se manda)
  faltan_medidas?: boolean; // ML pide las medidas del paquete y no hay: el portal se las pide al revendedor
  falta_gtin?: boolean;     // ML exige código de barras y ni el generado ni el cargado sirvieron: el portal se lo pide
}

/** Medidas del paquete que cargó algún revendedor para ese SKU (rev_medidas_paquete), como atributos de ML. */
export async function medidasGuardadas(sku: string): Promise<Atributo[]> {
  const { data } = await supabase.from("rev_medidas_paquete").select("alto_cm,ancho_cm,largo_cm,peso_g").eq("sku", sku).maybeSingle();
  if (!data) return [];
  return atributosMedidas({ alto: Number(data.alto_cm), ancho: Number(data.ancho_cm), largo: Number(data.largo_cm), peso: Number(data.peso_g) });
}

export interface PedidoProducto {
  itemId: string | null;           // publicación tradicional de Pret (null = solo catálogo)
  skus: string[];                  // colores ya controlados (en catálogo, con stock, precio ≥ mínimo)
  precios: Map<string, number>;
  cantidades: Map<string, number>;
  tradicional: boolean;
  catalogo: boolean;
  marca: string | null;            // ya controlado: solo si el producto es marca Pret
  titulo?: string;                 // título y modelo propios (publicar de a uno, con marca propia)
  modelo?: string;
  tiposVenta: TipoVenta[];
  pausada: boolean;
  recargoCuotas: number;           // % extra en Premium para que la ganancia quede igual que en Clásica
  comision: number;                // % estimado que se quedan ML + impuestos (para el recargo)
  // Precios con los cargos reales (1/12/2026):
  preciosTipo?: Partial<Record<TipoVenta, number>>; // ya calculado por tipo (publicar de a uno)
  preciosSku?: Record<string, Partial<Record<TipoVenta, number>>>; // precio propio de cada color (publicar de a uno)
  ganancia?: number;               // regla «ganancia %»: el precio se calcula acá con comisión, cargo fijo y envío reales
  bajar33?: boolean;               // otras reglas: bajar a $32.999 cuando así queda más plata
  costos?: Map<string, number>;    // mayorista por SKU (para ganancia y bajar33)
  minimos?: Map<string, number>;   // precio mínimo por SKU, para los precios que se calculan acá
}

/** Configuración del revendedor para publicaciones nuevas (fotos finales y descripción de la empresa). Sin nada cargado = vacía. */
export async function leerConfiguracion(revId: number): Promise<ConfiguracionRev> {
  const { data } = await supabase.from("rev_configuracion").select("descripcion_empresa, foto1_url, foto2_url").eq("revendedor_id", revId).maybeSingle();
  if (!data) return { descripcion_empresa: null, fotos: [null, null] };
  return { descripcion_empresa: data.descripcion_empresa ?? null, fotos: [data.foto1_url ?? null, data.foto2_url ?? null] };
}

const MSJ_GTIN = "Mercado Libre exige el código de barras de este producto y no aceptó el que probamos: completalo acá abajo (está en la etiqueta o el envase).";
const MSJ_MEDIDAS = "Mercado Libre pide las medidas del paquete y la publicación de Pret a Home no las tiene: cargalas acá abajo.";

/** Crea las publicaciones de UN producto en la cuenta del revendedor. `hechos` = claves ya publicadas (se saltean);
 *  `alGuardar` se llama después de cada intento (la cola guarda el avance, así un corte no repite publicaciones). */
export async function publicarProducto(rev: Revendedor, tokRev: string, tokPret: string, p: PedidoProducto,
  hechos = new Set<string>(), alGuardar?: (r: Resultado) => Promise<void>, cupo?: { restantes: number }): Promise<Resultado[]> {
  const resultados: Resultado[] = [];
  // Publicaciones que el revendedor ya tiene de cada SKU, con su condición de venta (para no crear duplicadas).
  const condiciones = new Map<string, Set<string>>();
  async function condicionesDe(sku: string): Promise<Set<string>> {
    if (condiciones.has(sku)) return condiciones.get(sku)!;
    const { data } = await supabase.from("rev_publicaciones").select("ml_item_id").eq("revendedor_id", rev.id).eq("sku", sku);
    const ids = [...new Set(((data ?? []) as { ml_item_id: string }[]).map((x) => x.ml_item_id))];
    // Además, lo que la cuenta ya tenga publicado con ese SKU aunque no esté vinculado (publicado a mano, o una cuenta
    // propia como LAVANCASA con su catálogo de siempre).
    const bus = await mlGet<{ results?: string[] }>(tokRev, `/users/${rev.ml_user_id}/items/search?seller_sku=${encodeURIComponent(sku)}&limit=50`);
    if (bus.status === 429) throw new LimiteML("Mercado Libre pidió ir más despacio.");
    for (const id of bus.body?.results ?? []) if (!ids.includes(id)) ids.push(id);
    const set = new Set<string>();
    for (const id of ids) {
      const r = await mlGet<{ status?: string; listing_type_id?: string; catalog_listing?: boolean }>(tokRev, `/items/${id}?attributes=id,status,listing_type_id,catalog_listing`);
      if (r.status === 429) throw new LimiteML("Mercado Libre pidió ir más despacio.");
      const c = condicionDeItem(r.body);
      if (c) set.add(c);
    }
    condiciones.set(sku, set);
    return set;
  }
  const anotar = async (r: Resultado) => { resultados.push(r); if (alGuardar) await alGuardar(r); };
  const filas = await publicacionesPret(p.skus);

  const imp = p.ganancia != null || p.bajar33 ? await impuestosPct() : 0;
  /** Precio de una publicación. Con «ganancia %» sale de los cargos reales de ML (categoría y medidas del paquete);
   *  con las otras reglas, el precio elegido (Premium con su recargo) y, si conviene, bajado a $32.999. */
  async function precioDe(sku: string, tv: TipoVenta, payload: Json): Promise<{ precio?: number; error?: string; faltan_medidas?: boolean; envio_estimado?: boolean }> {
    const propio = p.preciosSku?.[sku]?.[tv] ?? p.preciosTipo?.[tv];
    if (propio) return { precio: propio };
    const costo = p.costos?.get(sku), minimo = p.minimos?.get(sku);
    const datos = async (precioRef: number): Promise<{ d: Datos; sinMedidas: boolean; estimado: boolean }> => {
      const dims = dimensiones(payload.attributes as Atributo[]);
      // El envío cambia con el precio. Si Mercado Libre no lo informa, se usa una estimación por peso y se avisa (`estimado`).
      const segun = dims ? envioSegunPrecio((p) => envioConEstimado(tokRev, rev.ml_user_id, { dims, precio: p, tipo: tv })) : null;
      const e = segun ? await segun(precioRef) : null;
      return { d: { costo: costo!, impuestosPct: imp, envio: e?.costo ?? null, ...(segun ? { envioA: async (p: number) => (await segun(p))?.costo ?? null } : {}) }, sinMedidas: !dims, estimado: !!e?.estimado };
    };
    const cargos = cargosML(tokRev, String(payload.category_id), tv);
    if (p.ganancia != null) {
      if (!costo) return { error: "No tiene costo mayorista cargado." };
      const { d, sinMedidas, estimado } = await datos(ENVIO_GRATIS_DESDE);
      const precio = await precioParaGanancia(p.ganancia, d, cargos);
      if (precio == null) return d.envio == null
        ? { error: sinMedidas ? MSJ_MEDIDAS : "Mercado Libre no informó cuánto sale el envío, así que no se puede calcular el precio.", faltan_medidas: sinMedidas }
        : { error: "Con esa ganancia no se puede calcular el precio: probá con un porcentaje menor." };
      if (minimo != null && precio < minimo) return { error: `Con esa ganancia quedaría a $ ${precio.toLocaleString("es-AR")}, debajo del mínimo ($ ${minimo.toLocaleString("es-AR")}).` };
      return { precio, envio_estimado: estimado && precio >= ENVIO_GRATIS_DESDE };
    }
    const precio = precioPorTipo(p.precios.get(sku)!, tv, p.recargoCuotas, p.comision);
    if (precio == null) return { error: "Con ese recargo por cuotas el precio no se puede calcular: probá con un porcentaje menor." };
    if (p.bajar33 && costo && precio >= ENVIO_GRATIS_DESDE) {
      const abajo = await convieneBajar(precio, (await datos(precio)).d, cargos);
      if (abajo && (minimo == null || abajo.precio >= minimo)) return { precio: abajo.precio };
    }
    return { precio };
  }
  async function crear(sku: string, tipo: Resultado["tipo"], tv: TipoVenta, armar: Json, descripcion: string | null) {
    const calculado = await precioDe(sku, tv, armar);
    const base: Resultado = { sku, tipo, tipo_venta: tv, ok: false, precio: calculado.precio };
    if (calculado.precio == null) return anotar({ ...base, error: calculado.error, ...(calculado.faltan_medidas ? { faltan_medidas: true } : {}) });
    let payload: Json = { ...armar, price: Math.round(calculado.precio * 100) / 100 };
    let sinCodigo = false;
    if ((await condicionesDe(sku)).has(claveCondicion(tipo, tv))) {
      return anotar({ ...base, error: "Ya tenés una publicación igual de este producto (mismo tipo y mismas cuotas). Mercado Libre no permite publicaciones duplicadas: no se creó otra." });
    }
    if (cupo) {
      if (cupo.restantes <= 0) throw new PausaRitmo("cupo de la corrida");
      cupo.restantes--;
    }
    await dormirMs(conAzar(RITMO.pausaEntreCreacionesMs)); // espaciar las creaciones, como recomienda ML
    const v = await mlEnviar(tokRev, "POST", "/items/validate", payload);
    let errV = erroresML(v.status, v.body);
    // Código universal ya usado en otra categoría o marca de su cuenta: se reintenta sin GTIN (gtin.ts).
    const alt = esGtinRepetido(errV) ? sinGtin(payload) : null;
    if (alt) {
      payload = alt;
      sinCodigo = true;
      const v2 = await mlEnviar(tokRev, "POST", "/items/validate", payload);
      errV = erroresML(v2.status, v2.body);
    }
    // Valor de atributo con un id que ML ya no usa (la lista de la categoría cambió): se reintenta solo con el nombre (atributos.ts).
    const alt3 = sinValorViejo(payload, atributosInvalidos(errV));
    if (alt3) {
      payload = alt3;
      const v3 = await mlEnviar(tokRev, "POST", "/items/validate", payload);
      errV = erroresML(v3.status, v3.body);
    }
    // La categoría exige código y la de Pret no tiene: se usa uno generado para este revendedor y SKU (gtin.ts).
    // Si ese código choca con otro, se prueba con uno nuevo (hasta 3 veces).
    // Si el revendedor cargó el código, se usa ese y no se reemplaza; si ML lo rechaza, se le vuelve a pedir.
    let codigoGen: string | null = null, deRev = false;
    const faltaGtin = (e: string[]) => esGtinRequerido(e) || (codigoGen != null && esGtinRepetido(e));
    for (let i = 0; i < 3 && !deRev && faltaGtin(errV); i++) {
      ({ gtin: codigoGen, deRev } = await codigoGenerado(rev.id, sku, codigoGen != null));
      payload = conGtin(payload, codigoGen);
      sinCodigo = false;
      const v4 = await mlEnviar(tokRev, "POST", "/items/validate", payload);
      errV = erroresML(v4.status, v4.body);
    }
    if (faltaGtin(errV)) return anotar({ ...base, error: MSJ_GTIN, falta_gtin: true });
    if (faltanMedidas(errV)) return anotar({ ...base, error: MSJ_MEDIDAS, faltan_medidas: true });
    if (errV.length) return anotar({ ...base, error: "Mercado Libre no lo acepta: " + errV.join(" · ") });
    let c = await mlEnviar(tokRev, "POST", "/items", payload);
    let errC = erroresML(c.status, c.body);
    const alt2 = !codigoGen && esGtinRepetido(errC) ? sinGtin(payload) : null;
    if (alt2) {
      payload = alt2;
      sinCodigo = true;
      c = await mlEnviar(tokRev, "POST", "/items", payload);
      errC = erroresML(c.status, c.body);
    }
    for (let i = 0; i < 3 && !deRev && faltaGtin(errC); i++) {
      ({ gtin: codigoGen, deRev } = await codigoGenerado(rev.id, sku, codigoGen != null));
      payload = conGtin(payload, codigoGen);
      sinCodigo = false;
      c = await mlEnviar(tokRev, "POST", "/items", payload);
      errC = erroresML(c.status, c.body);
    }
    if (faltaGtin(errC)) return anotar({ ...base, error: MSJ_GTIN, falta_gtin: true });
    const it = c.body as { id?: string; permalink?: string; status?: string; title?: string } | null;
    if (faltanMedidas(errC)) return anotar({ ...base, error: MSJ_MEDIDAS, faltan_medidas: true });
    if (errC.length || !it?.id) return anotar({ ...base, error: "No se pudo crear: " + (errC.join(" · ") || `HTTP ${c.status}`) });
    const r: Resultado = { ...base, ok: true, ml_item_id: it.id, permalink: it.permalink, estado: it.status, ...(it.title ? { titulo: it.title } : {}) };
    if (calculado.envio_estimado) r.aviso = "El precio se calculó con un envío ESTIMADO por peso (Mercado Libre no informó el costo): revisá el precio.";
    if (descripcion) {
      const d = await mlEnviar(tokRev, "POST", `/items/${it.id}/description`, { plain_text: descripcion });
      if (d.status >= 300) r.aviso = "Se creó sin descripción (Mercado Libre no la aceptó); podés cargarla desde tu cuenta.";
    }
    if (codigoGen && !deRev) r.aviso = (r.aviso ? r.aviso + " " : "") + `Se publicó con un código de barras generado (${codigoGen}): la categoría lo exige y el producto no tiene uno registrado.`;
    if (sinCodigo) r.aviso = (r.aviso ? r.aviso + " " : "") + "Se publicó sin código de barras: ese código ya lo usás en otra publicación tuya de otra categoría o marca.";
    if (p.pausada) {
      const z = await mlEnviar(tokRev, "PUT", `/items/${it.id}`, { status: "paused" });
      if (z.status < 300) r.estado = "paused";
      else r.aviso = (r.aviso ? r.aviso + " " : "") + "No se pudo dejar pausada: quedó activa.";
    }
    // Queda vinculada al SKU enseguida (así el stock se le mantiene). Si la vinculación automática ya la tomó, no se repite.
    const { error } = await supabase.from("rev_publicaciones").insert({
      revendedor_id: rev.id, ml_item_id: it.id, ml_variation_id: null, sku, estado_ml: r.estado ?? null, precio: base.precio ?? null,
    });
    if (error && !/duplicate|unique/i.test(error.message)) console.error(`rev_publicaciones ${it.id}: ${error.message}`);
    condiciones.get(sku)?.add(claveCondicion(tipo, tv));
    await anotar(r);
  }

  if (p.tradicional && p.itemId) {
    const item = await leerItemPret(tokPret, p.itemId);
    const desc = await mlGet<{ plain_text?: string }>(tokPret, `/items/${p.itemId}/description`);
    // Lo que el revendedor dejó en Configuración: su descripción va después de la del producto y sus fotos finales, al final.
    const cfg = await leerConfiguracion(rev.id);
    const descripcion = agregarEmpresa(desc.body?.plain_text ? limpiarDescripcion(desc.body.plain_text, p.marca) : null, cfg.descripcion_empresa);
    const pics = new Map((item.pictures ?? []).map((x) => [x.id, x.secure_url || x.url || ""]));
    for (const col of coloresDe(item).filter((c) => p.skus.includes(c.sku))) {
      const pendientes = p.tiposVenta.filter((tv) => !hechos.has(claveResultado(col.sku, "tradicional", tv)));
      if (!pendientes.length) continue;
      const { quedan, fuera } = await sinFotosDeMarca((col.variacion.picture_ids ?? []).filter((i) => pics.get(i)));
      if (!quedan.length) {
        for (const tv of pendientes) await anotar({ sku: col.sku, tipo: "tradicional", tipo_venta: tv, ok: false, error: "No le quedan fotos propias para publicar." });
        continue;
      }
      if (fuera.length) console.log(`${col.sku}: ${fuera.length} foto(s) de marca o sin revisar no se copiaron`);
      const guardadas = await medidasGuardadas(col.sku); // si la publicación de Pret no trae las medidas del paquete
      for (const tv of pendientes) {
        await crear(col.sku, "tradicional", tv, conAtributosFijos(conMedidas(payloadTradicional(item, {
          variacion: col.variacion, fotos: combinarFotos(quedan.map((i) => pics.get(i)!), cfg.fotos.filter((f): f is string => !!f)), precio: 0,   // el precio lo pone crear()
          cantidad: p.cantidades.get(col.sku)!, tipoVenta: tv, marca: p.marca, titulo: p.titulo, modelo: p.modelo,
        }), guardadas), col.sku), descripcion);
      }
    }
  }

  if (p.catalogo) {
    let propias: string[] | undefined;
    for (const s of p.skus) {
      const pendientes = p.tiposVenta.filter((tv) => !hechos.has(claveResultado(s, "catalogo", tv)));
      if (!pendientes.length) continue;
      const f = filas.find((x) => x.sku === s && x.tipo === "catalogo" && x.catalog_product_id);
      if (!f) {
        // En la publicación masiva no es un error: ese color simplemente no tiene ficha de catálogo.
        if (!p.tradicional) for (const tv of pendientes) await anotar({ sku: s, tipo: "catalogo", tipo_venta: tv, ok: false, error: "Este color no tiene ficha de catálogo para sumarse." });
        continue;
      }
      // Decisión del usuario (11/12/2026): los revendedores no se suman a las fichas de catálogo de productos marca Pret
      // (competían con Pret a Home por la misma venta). Las otras marcas siguen pudiendo.
      if (esMarcaPropia(f.marca, propias ??= await marcasPropias())) {
        if (!p.tradicional) for (const tv of pendientes) await anotar({ sku: s, tipo: "catalogo", tipo_venta: tv, ok: false, error: CATALOGO_PRET_NO });
        continue;
      }
      const ci = await mlGet<{ category_id: string; attributes?: Atributo[]; sale_terms?: Atributo[] }>(tokPret, `/items/${f.ml_item_id}?attributes=category_id,attributes,sale_terms`);
      if (!ci.body?.category_id) {
        for (const tv of pendientes) await anotar({ sku: s, tipo: "catalogo", tipo_venta: tv, ok: false, error: "No pude leer la ficha de catálogo; probá de nuevo." });
        continue;
      }
      // Medidas del paquete: las de la publicación de catálogo de Pret o, si no las tiene, las de su tradicional, o las
      // que haya cargado un revendedor para ese SKU.
      let medidas = medidasPaquete(ci.body.attributes);
      const trad = filas.find((x) => x.sku === s && x.tipo === "tradicional");
      if (!medidas.length && trad) {
        const t = await mlGet<{ attributes?: Atributo[] }>(tokPret, `/items/${trad.ml_item_id}?attributes=attributes`);
        medidas = medidasPaquete(t.body?.attributes);
      }
      if (!medidas.length) medidas = await medidasGuardadas(s);
      for (const tv of pendientes) {
        await crear(s, "catalogo", tv, payloadCatalogo({
          categoryId: ci.body.category_id, catalogProductId: f.catalog_product_id!, sku: s, precio: 0,   // el precio lo pone crear()
          cantidad: p.cantidades.get(s)!, tipoVenta: tv, medidas, condicionesPret: ci.body.sale_terms,
        }), null);
      }
    }
  }
  return resultados;
}

// ───────────────────────── cola de publicación masiva ─────────────────────────
interface FilaCola { id: number; revendedor_id: number; item_id: string | null; skus: string[]; todos_colores: boolean; opciones: OpcionesMasivasJson; resultados: Resultado[]; intentos: number }
type OpcionesMasivasJson = Omit<OpcionesMasivas, "tiposVenta" | "todosColores" | "recargoCuotas" | "bajar33"> & { tipos_venta: TipoVenta[]; recargo_cuotas?: number; bajar_33?: boolean };

/** Toma un producto pendiente (atómico: si otro proceso lo tomó primero, no lo repite). */
async function tomarSiguiente(): Promise<FilaCola | null> {
  for (let i = 0; i < 5; i++) {
    const { data: c } = await supabase.from("rev_publicar_cola").select("id").eq("estado", "pendiente").order("id").limit(1);
    if (!c?.length) return null;
    const { data } = await supabase.from("rev_publicar_cola")
      .update({ estado: "procesando", tomado_at: new Date().toISOString() })
      .eq("id", c[0].id).eq("estado", "pendiente").select("id,revendedor_id,item_id,skus,todos_colores,opciones,resultados,intentos");
    if (data?.length) {
      const f = data[0] as FilaCola;
      await supabase.from("rev_publicar_cola").update({ intentos: f.intentos + 1 }).eq("id", f.id);
      return f;
    }
  }
  return null;
}

/** Productos que quedaron "procesando" por un corte (más de 10 min): vuelven a la cola (hasta 3 intentos). */
async function liberarTrabados() {
  const limite = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { data } = await supabase.from("rev_publicar_cola").select("id,intentos,resultados").eq("estado", "procesando").lt("tomado_at", limite);
  for (const f of (data ?? []) as { id: number; intentos: number; resultados: Resultado[] }[]) {
    if (f.intentos >= 3) {
      await supabase.from("rev_publicar_cola").update({
        estado: f.resultados.some((r) => r.ok) ? "parcial" : "error", error: "Se cortó varias veces; quedó a medias.", terminado_at: new Date().toISOString(),
      }).eq("id", f.id);
    } else {
      await supabase.from("rev_publicar_cola").update({ estado: "pendiente" }).eq("id", f.id).eq("estado", "procesando");
    }
  }
}

/** Mismo fallo ya anotado: igual producto, tipo, tipo de venta y motivo (error o aviso). */
export const repetido = (a: Resultado, b: Resultado) =>
  !a.ok && !b.ok && !a.ml_item_id && !b.ml_item_id && a.sku === b.sku && a.tipo === b.tipo && a.tipo_venta === b.tipo_venta
  && (a.error ?? null) === (b.error ?? null) && (a.aviso ?? null) === (b.aviso ?? null);

/** Atributos que Mercado Libre exige y las publicaciones de Pret no traen, por prefijo de SKU (ver ATRIBUTOS_FIJOS).
 *  TOWEL_TYPE (categoría de toallas): sin él ML rechaza toda publicación de las Cannon (9/12/2026). */
export const ATRIBUTOS_FIJOS: { prefijo: string; atributo: Atributo }[] = [
  { prefijo: "TT-CANNON", atributo: { id: "TOWEL_TYPE", value_id: "53803223", value_name: "Toalla y toallon" } },
];
/** Suma esos atributos al payload solo si el producto no los trae (nunca pisa lo que ya tiene). */
export function conAtributosFijos<T extends { attributes?: unknown }>(payload: T, sku: string): T {
  const extra = ATRIBUTOS_FIJOS.filter((a) => sku.startsWith(a.prefijo)).map((a) => a.atributo);
  if (!extra.length) return payload;
  const attrs = ((payload.attributes as Atributo[] | undefined) ?? []);
  const faltan = extra.filter((e) => !attrs.some((x) => x.id === e.id && (x.value_id || x.value_name)));
  if (!faltan.length) return payload;
  return { ...payload, attributes: [...attrs.filter((x) => !faltan.some((f) => f.id === x.id)), ...faltan] };
}

/** Rechazo de contenido de Mercado Libre (falta un atributo, medidas, etc.): reintentar igual no lo arregla. */
export const falloDefinitivo = (r: Resultado) => !r.ok && !r.ml_item_id && (/^Mercado Libre no lo acepta:/.test(r.error ?? "") || !!r.falta_gtin);

async function procesarFila(f: FilaCola, tokPret: string, cupo: { restantes: number }) {
  const op = f.opciones;
  const { data: revRow } = await supabase.from("rev_revendedores").select(COLUMNAS_REVENDEDOR).eq("id", f.revendedor_id).maybeSingle();
  const rev = revRow as Revendedor | null;
  const terminar = (estado: string, error: string | null, resultados: Resultado[]) =>
    supabase.from("rev_publicar_cola").update({ estado, error, resultados, terminado_at: new Date().toISOString() }).eq("id", f.id);
  if (!rev || !(await cuentaPuedePublicar(rev))) return terminar("error", "La cuenta de Mercado Libre no está conectada.", f.resultados);
  const tokRev = await tokenValido(supabase, rev);
  if (!tokRev) return terminar("error", "La cuenta de Mercado Libre se desconectó.", f.resultados);

  // Colores: los elegidos y, si se pidió, todos los de esa publicación de Pret.
  let skus = [...f.skus];
  let item: ItemML | null = null;
  if (f.item_id) {
    item = await leerItemPret(tokPret, f.item_id);
    const delItem = coloresDe(item).map((c) => c.sku);
    skus = f.todos_colores ? [...new Set([...skus.filter((s) => delItem.includes(s)), ...delItem])] : skus.filter((s) => delItem.includes(s));
  }
  const filas = await publicacionesPret(skus);
  const d = await datosSkus(skus, true, rev.id); // el costo hace falta también para ofrecer bajar de $33.000
  const comision = await comisionMLEstimada();
  const marcaOk = !!op.marca && !!item && esMarcaPropia(marcaDe(item), await marcasPropias());

  const previos = [...f.resultados];
  // Lo ya publicado y lo que ML rechazó por su contenido no se vuelve a intentar: antes cada corrida gastaba su cupo
  // en reintentar los mismos rechazos y nunca llegaba al resto (9/12/2026).
  const hechos = new Set(previos.filter((r) => r.ok || falloDefinitivo(r)).map((r) => claveResultado(r.sku, r.tipo, r.tipo_venta)));
  const nuevos: Resultado[] = [];
  const precios = new Map<string, number>(), cantidades = new Map<string, number>(), validos: string[] = [];
  const costos = new Map<string, number>(), minimos = new Map<string, number>();
  const saltear = (sku: string, error: string) => {
    if (previos.some((r) => r.sku === sku && !r.ok && r.error === error)) return;
    nuevos.push({ sku, tipo: op.tradicional ? "tradicional" : "catalogo", tipo_venta: op.tipos_venta[0], ok: false, error });
  };
  for (const s of skus) {
    const precioPret = filas.find((x) => x.sku === s && x.tipo === "tradicional" && x.ml_item_id === f.item_id)?.precio
      ?? filas.find((x) => x.sku === s)?.precio ?? null;
    // Con «ganancia %» el precio se calcula al publicar (necesita categoría y medidas); acá solo se controla el costo.
    const porGanancia = op.regla.tipo === "margen";
    const precio = porGanancia ? (d.costo(s) != null ? 0 : null) : precioPorRegla(op.regla, { pret: precioPret != null ? Number(precioPret) : null, costo: d.costo(s) }, comision);
    const minimo = d.minimo(s);
    if (!d.habilitado(s)) { if (f.skus.includes(s)) saltear(s, "No está en tu catálogo."); continue; }
    if (d.stock(s) < 1) { if (f.skus.includes(s)) saltear(s, "Sin stock para ofrecer."); continue; }
    if (precio == null) { saltear(s, op.regla.tipo === "costo_pct" || op.regla.tipo === "margen" ? "No tiene costo mayorista cargado." : "No encontré el precio de Pret a Home."); continue; }
    if (!porGanancia && minimo != null && precio < minimo) { saltear(s, `Con esa regla quedaría a $ ${precio.toLocaleString("es-AR")}, debajo del mínimo ($ ${minimo.toLocaleString("es-AR")}).`); continue; }
    precios.set(s, precio); cantidades.set(s, d.stock(s)); validos.push(s);
    if (d.costo(s) != null) costos.set(s, d.costo(s)!);
    if (minimo != null) minimos.set(s, minimo);
  }
  // Aviso (sin publicación ni error): pidió su marca pero el producto no es Pret → va con la marca original.
  if (op.marca && !marcaOk && op.tradicional && item && !previos.some((r) => r.aviso && !r.ml_item_id && !r.error)) {
    nuevos.push({ sku: validos[0] ?? skus[0] ?? "", tipo: "tradicional", tipo_venta: op.tipos_venta[0], ok: false, aviso: `Va con su marca original (${marcaDe(item) ?? "del proveedor"}): solo los productos Pret se pueden publicar con tu marca.` });
  }

  const guardar = async () => { await supabase.from("rev_publicar_cola").update({ resultados: [...previos, ...nuevos] }).eq("id", f.id); };
  await guardar();
  if (validos.length) {
    await publicarProducto(rev, tokRev, tokPret, {
      itemId: f.item_id, skus: validos, precios, cantidades, tradicional: op.tradicional && !!f.item_id, catalogo: op.catalogo,
      marca: marcaOk ? op.marca : null, tiposVenta: op.tipos_venta, pausada: op.pausada,
      recargoCuotas: Number(op.recargo_cuotas ?? 0) || 0, comision,
      ganancia: op.regla.tipo === "margen" ? op.regla.valor : undefined, bajar33: op.regla.tipo !== "margen" && op.bajar_33 === true, costos, minimos,
    }, hechos, async (r) => {
      // Un error que ya figura (mismo producto, tipo y motivo) no se vuelve a anotar: un producto que ML rechaza siempre
      // se reintenta en cada corrida, y sin esto la lista crecía sin fin (11.129 filas con 5 productos, 9/12/2026) y
      // cada guardado reescribía todo.
      if (!r.ok && !r.ml_item_id && [...previos, ...nuevos].some((x) => repetido(x, r))) return;
      nuevos.push(r); await guardar();
    }, cupo);
  }
  const todos = [...previos, ...nuevos].filter((r) => r.ml_item_id || r.error); // los avisos no cuentan para el estado
  const sinNada = !todos.length;
  await terminar(sinNada ? "error" : estadoFinal(todos), sinNada ? "No había nada para publicar en este producto." : null, [...previos, ...nuevos]);
}

/** Procesa la cola mientras quede tiempo (la función tiene un límite de duración). Devuelve cuántos productos procesó. */
export async function procesarCola(presupuestoMs = 100_000): Promise<{ procesados: number; pausado?: string }> {
  const inicio = Date.now();
  // Si ML pidió frenar hace poco, esta corrida no hace nada (la pausa crece si vuelve a pasar).
  const { data: est } = await supabase.from("rev_sync_estado").select("detalle").eq("clave", "publicar_pausa").maybeSingle();
  const pausa = (est?.detalle ?? {}) as { hasta?: string; veces?: number };
  if (pausa.hasta && Date.parse(pausa.hasta) > Date.now()) return { procesados: 0, pausado: `hasta ${pausa.hasta}` };
  await liberarTrabados();
  let procesados = 0, frenado = false;
  let tokPret: string | null = null;
  const cupo = { restantes: RITMO.creacionesPorCorrida };
  while (Date.now() - inicio < presupuestoMs && cupo.restantes > 0) {
    const f = await tomarSiguiente();
    if (!f) break;
    try {
      tokPret ??= await tokenPret();
      await procesarFila(f, tokPret, cupo);
    } catch (e) {
      if (e instanceof PausaRitmo || e instanceof LimiteML) {
        // No es un error del producto: vuelve a la cola tal como estaba (sin gastar un intento) y se sigue después.
        // Salvo que la corrida no haya avanzado nada (ni una publicación ni un resultado nuevo): ahí sí cuenta un intento,
        // así una fila que da vueltas sin avanzar termina en error en vez de repetirse cada minuto para siempre.
        const { data: ahora } = await supabase.from("rev_publicar_cola").select("resultados").eq("id", f.id).maybeSingle();
        const sinAvance = e instanceof PausaRitmo && ((ahora?.resultados as unknown[] | undefined)?.length ?? 0) <= f.resultados.length;
        const intentos = sinAvance ? f.intentos + 1 : f.intentos;
        if (sinAvance && intentos >= 3) {
          await supabase.from("rev_publicar_cola").update({ estado: "error", error: "Dio vueltas sin avanzar; se frenó para no sobrecargar el sistema.", terminado_at: new Date().toISOString() }).eq("id", f.id);
        } else {
          await supabase.from("rev_publicar_cola").update({ estado: "pendiente", intentos }).eq("id", f.id);
        }
        if (e instanceof LimiteML) {
          frenado = true;
          const veces = (pausa.veces ?? 0) + 1;
          const hasta = new Date(Date.now() + minutosDePausa(veces) * 60_000).toISOString();
          await supabase.from("rev_sync_estado").upsert({ clave: "publicar_pausa", ultimo_at: new Date().toISOString(), resultado: "pausa_por_limite_ml", detalle: { hasta, veces } }, { onConflict: "clave" });
        }
        break;
      }
      console.error(`cola ${f.id}:`, (e as Error).message);
      // Error pasajero (ML, red): vuelve a la cola; el reintento saltea lo ya publicado.
      await supabase.from("rev_publicar_cola").update({ estado: f.intentos + 1 >= 3 ? "error" : "pendiente", error: (e as Error).message }).eq("id", f.id);
    }
    procesados++;
  }
  // Una corrida sin que ML pida frenar reinicia la cuenta de pausas.
  if (!frenado && pausa.veces) await supabase.from("rev_sync_estado").upsert({ clave: "publicar_pausa", ultimo_at: new Date().toISOString(), resultado: "ok", detalle: { veces: 0 } }, { onConflict: "clave" });
  return { procesados };
}

/** Código de barras para este revendedor y SKU: el que cargó él (rev_gtin_generado, origen 'revendedor') o uno generado
 *  (gtin.ts), que se reutiliza salvo que se pida otro. */
async function codigoGenerado(revId: number, sku: string, otro: boolean): Promise<{ gtin: string; deRev: boolean }> {
  if (!otro) {
    const { data, error } = await supabase.from("rev_gtin_generado").select("gtin,origen").eq("revendedor_id", revId).eq("sku", sku).maybeSingle();
    if (error) throw new Error(`rev_gtin_generado: ${error.message}`);
    if (data?.gtin) return { gtin: data.gtin as string, deRev: data.origen === "revendedor" };
  }
  for (let i = 0; i < 5; i++) {
    const gtin = generarGtin();
    const { error } = await supabase.from("rev_gtin_generado")
      .upsert({ revendedor_id: revId, sku, gtin, origen: "generado", creado_at: new Date().toISOString() }, { onConflict: "revendedor_id,sku" });
    if (!error) return { gtin, deRev: false };
    if (!/duplicate|unique/i.test(error.message)) throw new Error(`rev_gtin_generado: ${error.message}`);
  }
  throw new Error("No se pudo generar un código de barras nuevo.");
}
