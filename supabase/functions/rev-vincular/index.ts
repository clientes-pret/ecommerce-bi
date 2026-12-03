// supabase/functions/rev-vincular/index.ts
//
// Vinculación automática de las publicaciones de cada revendedor con los SKU del catálogo.
//
// Para cada revendedor activo: lee SUS publicaciones en Mercado Libre (SOLO LECTURA, con las credenciales que él autorizó),
// reconoce cada una por su `seller_custom_field` (el SKU que cargó al publicar) y deja el resultado en `rev_publicaciones`:
//   - SKU que está en el catálogo habilitado → publicación vinculada (se usa para sincronizar su stock).
//   - SKU que no está, o publicación sin SKU → queda "sin reconocer" (sku nulo): el revendedor la puede vincular a mano
//     desde el portal, y esos vínculos manuales NUNCA se pisan.
// No borra nada, no escribe en Mercado Libre, no toca Ecomm-App ni cuentas de Pret/Lavan.
//
// Cómo corre: la base llama una vez por hora; esa llamada solo lanza una llamada por revendedor (`?r=<id>`), que contesta
// enseguida y sigue trabajando de fondo. Así cada cuenta tiene su propio tiempo y una grande o con problemas no deja sin
// vincular a las demás.
//
// Seguridad: igual que rev-sync, la llamada lleva ?t=<token> y se valida contra la base (Vault). La dispara la base.

import { createClient } from "jsr:@supabase/supabase-js@2";
import { COLUMNAS_REVENDEDOR, dormir, mlGet, type Revendedor, tokenValido } from "../_shared/rev_ml.ts";
import { type FilaEstado, PREFIJO, resumirVinculacion } from "./estado.ts";
import { leerDetalles } from "./lectura.ts";
import { completarPorProductoDeUsuario, type ItemML, normSku, planificarVinculos, type PubExistente, vinculosDeItem } from "./logic.ts";

const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const MAX_PAGINAS = 300; // 30.000 publicaciones por revendedor (de a 100): tope de seguridad
const TIEMPO_MAXIMO_MS = 330_000; // Supabase corta la función a los 400 s: antes de eso se guarda el motivo

type Json = Record<string, unknown>;

async function leerTodo<T>(tabla: string, columnas: string, orden: string, filtro?: (q: any) => any): Promise<T[]> {
  const out: T[] = [];
  for (let desde = 0;; desde += 1000) {
    let q = supabase.from(tabla).select(columnas);
    if (filtro) q = filtro(q);
    const { data, error } = await q.order(orden, { ascending: true }).range(desde, desde + 999);
    if (error) throw new Error(`${tabla}: ${error.message}`);
    out.push(...((data ?? []) as T[]));
    if (!data || data.length < 1000) break;
  }
  return out;
}

type PaginaML = { results?: string[]; paging?: { total?: number }; scroll_id?: string };

/** Ids de todas las publicaciones del revendedor (cualquier estado). Con `search_type=scan` (de a 100, con scroll_id):
 *  la búsqueda común por offset corta en 1.000 y PINARHOME tiene más (25/11/2026: 1.112; quedaban ~66 sin leer). */
async function idsDePublicaciones(token: string, mlUserId: number): Promise<{ ids: string[]; truncado: boolean } | null> {
  const ids = new Set<string>();
  let scroll: string | null = null;
  let total = 0;
  for (let pagina = 0; pagina < MAX_PAGINAS; pagina++) {
    const q: string = scroll ? `&scroll_id=${encodeURIComponent(scroll)}` : "";
    const r: { status: number; body: PaginaML | null } = await mlGet<PaginaML>(
      token,
      `/users/${mlUserId}/items/search?search_type=scan&limit=100${q}`,
    );
    if (!r.body) throw new Error(`ML lista de publicaciones -> HTTP ${r.status}`);
    total = r.body.paging?.total ?? total;
    const lote = r.body.results ?? [];
    if (lote.length === 0) break;
    for (const id of lote) ids.add(id);
    scroll = r.body.scroll_id ?? null;
    if (!scroll || ids.size >= total) break;
    await dormir(300);
  }
  return { ids: [...ids], truncado: ids.size < total };
}

async function vincularRevendedor(rev: Revendedor, catalogo: Map<string, string>, limite: number): Promise<Json> {
  const token = await tokenValido(supabase, rev);
  if (!token) return { revendedor: rev.nickname, ok: false, motivo: "sin credencial vigente" };

  const lista = await idsDePublicaciones(token, rev.ml_user_id);
  if (!lista) return { revendedor: rev.nickname, ok: false, motivo: "no se pudo leer la lista de publicaciones" };
  const items = await leerDetalles(
    lista.ids,
    "id,status,price,seller_custom_field,user_product_id,variations,attributes",
    { get: <T>(ruta: string) => mlGet<T>(token, ruta), dormir },
    limite,
  );

  // Las cerradas no se pueden reactivar ni vender: no se vinculan.
  // Las filas sin SKU toman el de su publicación "sincronizada" (mismo producto de usuario), aunque esa esté cerrada.
  const todas = items.flatMap(vinculosDeItem);
  const vinculos = completarPorProductoDeUsuario(items.filter((it) => it.status !== "closed").flatMap(vinculosDeItem), todas);
  const existentes = await leerTodo<PubExistente>(
    "rev_publicaciones",
    "id,ml_item_id,ml_variation_id,sku,vinculo,estado_ml,precio",
    "id",
    (q) => q.eq("revendedor_id", rev.id),
  );
  const plan = planificarVinculos(vinculos, catalogo, existentes);

  const ahora = new Date().toISOString();
  for (let i = 0; i < plan.nuevas.length; i += 200) {
    const filas = plan.nuevas.slice(i, i + 200).map((n) => ({ ...n, revendedor_id: rev.id, vinculo: "auto" }));
    const { error } = await supabase.from("rev_publicaciones").insert(filas);
    if (error && error.code !== "23505") throw new Error(`rev_publicaciones insert: ${error.message}`);
  }
  // `id` es "generated always": no admite upsert. La actualización va en lote por una función de la base.
  for (let i = 0; i < plan.actualizar.length; i += 200) {
    const { error } = await supabase.rpc("rev_publicaciones_actualizar", { p: plan.actualizar.slice(i, i + 200) });
    if (error) throw new Error(`rev_publicaciones update: ${error.message}`);
  }

  return {
    revendedor: rev.nickname,
    ok: true,
    publicaciones_en_ml: lista.ids.length,
    truncado: lista.truncado,
    vinculos_leidos: vinculos.length,
    nuevas: plan.nuevas.length,
    actualizadas: plan.actualizar.length,
    sin_cambios: plan.sin_cambios,
    sin_reconocer: plan.sin_reconocer,
  };
}

const revendedoresActivos = () => leerTodo<Revendedor>("rev_revendedores", COLUMNAS_REVENDEDOR, "id", (q) => q.eq("estado", "activo"));

async function guardarEstado(fila: Json): Promise<void> {
  const { error } = await supabase.from("rev_sync_estado").upsert(fila, { onConflict: "clave" });
  if (error) throw new Error(`rev_sync_estado: ${error.message}`);
}

async function publicarResumen(revs: Revendedor[]): Promise<void> {
  const { data, error } = await supabase.from("rev_sync_estado").select("clave,ultimo_at,resultado,detalle").like("clave", "vinculacion%");
  if (error) throw new Error(`rev_sync_estado: ${error.message}`);
  const filas = (data ?? []) as FilaEstado[];
  const anterior = filas.find((f) => f.clave === "vinculacion")?.ultimo_at ?? null;
  await guardarEstado(resumirVinculacion(revs, filas.filter((f) => f.clave.startsWith(PREFIJO)), new Date(), anterior));
}

/** El trabajo de un revendedor: leer, vincular, guardar su resultado y rehacer el resumen. */
async function procesar(rev: Revendedor, revs: Revendedor[]): Promise<void> {
  const t0 = Date.now();
  let catalogoTam = 0;
  let resultado: Json;
  try {
    const catalogo = new Map<string, string>();
    for (const c of await leerTodo<{ sku: string }>("rev_catalogo", "sku", "sku", (q) => q.eq("habilitado", true))) {
      catalogo.set(normSku(c.sku), c.sku);
    }
    catalogoTam = catalogo.size;
    resultado = await vincularRevendedor(rev, catalogo, t0 + TIEMPO_MAXIMO_MS);
  } catch (e) {
    const mensaje = e instanceof Error ? e.message : String(e);
    console.error(`rev-vincular ${rev.ml_user_id}: ${mensaje}`);
    resultado = { revendedor: rev.nickname, ok: false, motivo: mensaje };
  }
  try {
    await guardarEstado({
      clave: `${PREFIJO}${rev.id}`,
      ultimo_at: new Date().toISOString(),
      resultado: resultado.ok ? "ok" : "con_fallas",
      detalle: { catalogo: catalogoTam, segundos: Math.round((Date.now() - t0) / 100) / 10, resultado },
    });
    await publicarResumen(revs);
  } catch (e) {
    console.error(`rev-vincular ${rev.ml_user_id}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Lanza una llamada por revendedor activo. Antes rehace el resumen: si las corridas anteriores se cortaron, se nota. */
async function repartir(token: string, revs: Revendedor[]): Promise<Json> {
  await publicarResumen(revs);
  const base = `${Deno.env.get("SUPABASE_URL")}/functions/v1/rev-vincular?t=${encodeURIComponent(token)}`;
  const noLanzados: string[] = [];
  await Promise.all(revs.map(async (rev) => {
    try {
      const r = await fetch(`${base}&r=${rev.id}`, { method: "POST" });
      await r.body?.cancel();
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
    } catch (e) {
      console.error(`rev-vincular: no se pudo lanzar ${rev.ml_user_id}: ${e instanceof Error ? e.message : String(e)}`);
      noLanzados.push(String(rev.nickname));
    }
  }));
  return { ok: noLanzados.length === 0, revendedores: revs.length, no_lanzados: noLanzados };
}

const responder = (cuerpo: Json, status = 200) => new Response(JSON.stringify(cuerpo), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const token = url.searchParams.get("t") ?? "";
  const { data: tokenOk, error: tokenError } = await supabase.rpc("rev_sync_token_valido", { p: token });
  if (tokenError || tokenOk !== true) return new Response("No autorizado", { status: 401 });
  try {
    const revs = await revendedoresActivos();
    const pedido = url.searchParams.get("r");
    if (pedido === null) return responder(await repartir(token, revs));
    const rev = revs.find((r) => String(r.id) === pedido);
    if (!rev) return responder({ ok: false, error: "revendedor inexistente o no activo" }, 404);
    // Se contesta ya y se sigue de fondo: nadie queda esperando y no corre el límite de espera de la respuesta.
    const tarea = procesar(rev, revs);
    // deno-lint-ignore no-explicit-any
    const runtime = (globalThis as any).EdgeRuntime;
    if (runtime?.waitUntil) runtime.waitUntil(tarea);
    else await tarea;
    return responder({ ok: true, revendedor: rev.nickname }, 202);
  } catch (e) {
    const mensaje = e instanceof Error ? e.message : String(e);
    console.error("rev-vincular:", mensaje);
    return responder({ ok: false, error: mensaje }, 500);
  }
});
