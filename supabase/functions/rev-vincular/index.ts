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
// vincular a las demás. Además cada cuenta se lee de a tandas, una llamada por tanda (tandas.ts).
//
// Seguridad: igual que rev-sync, la llamada lleva ?t=<token> y se valida contra la base (Vault). La dispara la base.

import { createClient } from "jsr:@supabase/supabase-js@2";
import { COLUMNAS_REVENDEDOR, dormir, mlGet, type Revendedor, tokenValido } from "../_shared/rev_ml.ts";
import { type FilaEstado, PREFIJO, resumirVinculacion } from "./estado.ts";
import { leerDetalles } from "./lectura.ts";
import { normSku, planificarVinculos, recienCreada, type PubExistente, type VinculoML, vinculosDeItem } from "./logic.ts";
import { anotarSkus, type Cuentas, falta, type Paso, pasoInicial, resolver, separar, TANDA } from "./tandas.ts";

const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const MAX_PAGINAS = 300; // 30.000 publicaciones por revendedor (de a 100): tope de seguridad
const TIEMPO_MAXIMO_MS = 330_000; // Supabase corta la función a los 400 s: antes de eso se guarda el motivo

const CAMPOS = "id,status,date_created,price,seller_custom_field,user_product_id,variations,attributes";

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

type Mapa = Map<string, string>;

async function guardarVinculos(rev: Rev, catalogo: Mapa, vinculos: VinculoML[], cuentas: Cuentas): Promise<void> {
  const items = [...new Set(vinculos.map((v) => v.ml_item_id))];
  const existentes: PubExistente[] = [];
  for (let i = 0; i < items.length; i += 100) {
    existentes.push(...await leerTodo<PubExistente>(
      "rev_publicaciones",
      "id,ml_item_id,ml_variation_id,sku,vinculo,estado_ml,precio",
      "id",
      (q) => q.eq("revendedor_id", rev.id).in("ml_item_id", items.slice(i, i + 100)),
    ));
  }
  const plan = planificarVinculos(vinculos, catalogo, existentes, rev.sistema_mixto === true);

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

  cuentas.vinculos_leidos += vinculos.length;
  cuentas.nuevas += plan.nuevas.length;
  cuentas.actualizadas += plan.actualizar.length;
  cuentas.sin_cambios += plan.sin_cambios;
  cuentas.sin_reconocer += plan.sin_reconocer;
}

/** Anota como cerradas las publicaciones que ML cerró. La vinculación no las vincula (no se pueden reactivar ni vender),
 *  pero antes tampoco les actualizaba el estado: seguían figurando «activas» para siempre y rev-sync les mandaba stock
 *  que ML rechaza (10/12/2026: 17 publicaciones, HTTP 400 cada 5 minutos). No toca SKU ni vínculo ni borra filas. */
async function marcarCerradas(revId: number, ids: string[]): Promise<void> {
  for (let i = 0; i < ids.length; i += 100) {
    const { error } = await supabase.from("rev_publicaciones").update({ estado_ml: "closed" })
      .eq("revendedor_id", revId).in("ml_item_id", ids.slice(i, i + 100)).or("estado_ml.is.null,estado_ml.neq.closed");
    if (error) throw new Error(`rev_publicaciones cerradas: ${error.message}`);
  }
}

/** La lista de publicaciones de ML (`items/search`) no trae las cerradas, así que `marcarCerradas` nunca las veía
 *  (10/12/2026: Florinda 1.123 en ML contra 1.179 guardadas). Las que tenemos como no cerradas y ML ya no lista se leen
 *  de a una y se les guarda el estado real; solo cambia `estado_ml`. */
async function actualizarFueraDeLista(revId: number, token: string, enLista: string[], limite: number): Promise<number> {
  const vistas = new Set(enLista);
  const guardadas = await leerTodo<{ ml_item_id: string }>("rev_publicaciones", "ml_item_id", "id",
    (q) => q.eq("revendedor_id", revId).or("estado_ml.is.null,estado_ml.neq.closed"));
  const faltan = [...new Set(guardadas.map((g) => g.ml_item_id).filter((id) => id && !vistas.has(id)))];
  if (!faltan.length) return 0;
  const items = await leerDetalles(faltan, "id,status", { get: <T>(ruta: string) => mlGet<T>(token, ruta), dormir }, limite);
  const porEstado = new Map<string, string[]>();
  for (const it of items) if (it.status) porEstado.set(it.status, [...(porEstado.get(it.status) ?? []), it.id]);
  let n = 0;
  for (const [estado, ids] of porEstado) {
    for (let i = 0; i < ids.length; i += 100) {
      const { error, count } = await supabase.from("rev_publicaciones").update({ estado_ml: estado }, { count: "exact" })
        .eq("revendedor_id", revId).in("ml_item_id", ids.slice(i, i + 100)).or(`estado_ml.is.null,estado_ml.neq.${estado}`);
      if (error) throw new Error(`rev_publicaciones fuera de la lista: ${error.message}`);
      n += count ?? 0;
    }
  }
  return n;
}

/** Una tanda: lee las próximas publicaciones (o, al final, resuelve las que quedaron esperando) y guarda. */
async function hacerTanda(rev: Rev, catalogo: Mapa, anterior: Paso | null, limite: number): Promise<Paso> {
  const token = await tokenValido(supabase, rev);
  if (!token) throw new Error("sin credencial vigente");

  let paso = anterior;
  if (!paso) {
    const lista = await idsDePublicaciones(token, rev.ml_user_id);
    if (!lista) throw new Error("no se pudo leer la lista de publicaciones");
    if (!lista.truncado) {
      // Nunca frena la vinculación: si falla, queda en el registro y se reintenta en la próxima corrida.
      try {
        const n = await actualizarFueraDeLista(rev.id, token, lista.ids, limite);
        if (n) console.log(`rev-vincular ${rev.id}: ${n} publicaciones fuera de la lista de ML con estado actualizado`);
      } catch (e) {
        console.error(`rev-vincular ${rev.id}: estado de publicaciones fuera de la lista: ${(e as Error).message}`);
      }
    }
    paso = pasoInicial(lista.ids, lista.truncado, Date.now());
  }

  if (paso.ids.length) {
    const items = await leerDetalles(
      paso.ids.slice(0, TANDA),
      CAMPOS,
      { get: <T>(ruta: string) => mlGet<T>(token, ruta), dormir },
      limite,
    );
    paso.ids = paso.ids.slice(TANDA);
    // Las cerradas no se pueden reactivar ni vender: no se vinculan, pero siguen diciendo qué producto es.
    anotarSkus(paso.skus, items.flatMap(vinculosDeItem));
    // En cuentas mixtas, una publicación recién creada todavía puede estar siendo anotada por rev-publicar: si se la
    // anotara acá primero quedaría sin vincular para siempre, así que se deja para la próxima corrida.
    const abiertas = items.filter((it) => it.status !== "closed" && !(rev.sistema_mixto && recienCreada(it, Date.now())));
    await marcarCerradas(rev.id, items.filter((it) => it.status === "closed").map((it) => it.id));
    const { listas, pendientes } = separar(abiertas.flatMap(vinculosDeItem));
    paso.pendientes.push(...pendientes);
    await guardarVinculos(rev, catalogo, listas, paso.cuentas);
  } else {
    await guardarVinculos(rev, catalogo, resolver(paso.pendientes.slice(0, TANDA), paso.skus), paso.cuentas);
    paso.pendientes = paso.pendientes.slice(TANDA);
  }
  return paso;
}

/** Prueba que NO escribe nada (`?r=<id>&simular=1&desde=<n>`): lee una tanda y cuenta qué cambiaría, sobre todo cuántos
 *  vínculos se perderían, y compara una muestra contra la lectura de a una. Para usar antes de confiar en un cambio de ML. */
async function simular(rev: Rev, desde: number): Promise<Json> {
  const token = await tokenValido(supabase, rev);
  if (!token) return { ok: false, error: "sin credencial vigente" };
  const lista = await idsDePublicaciones(token, rev.ml_user_id);
  const ids = (lista?.ids ?? []).slice(desde, desde + TANDA);
  const get = <T>(ruta: string) => mlGet<T>(token, ruta);
  const items = await leerDetalles(ids, CAMPOS, { get, dormir }, Date.now() + 60_000);
  const catalogo = new Map((await leerTodo<{ sku: string }>("rev_catalogo", "sku", "sku", (q) => q.eq("habilitado", true))).map((c) => [normSku(c.sku), c.sku]));
  const { listas, pendientes } = separar(items.filter((it) => it.status !== "closed").flatMap(vinculosDeItem));
  const existentes: PubExistente[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    existentes.push(...await leerTodo<PubExistente>("rev_publicaciones", "id,ml_item_id,ml_variation_id,sku,vinculo,estado_ml,precio", "id",
      (q) => q.eq("revendedor_id", rev.id).in("ml_item_id", ids.slice(i, i + 100))));
  }
  const plan = planificarVinculos(listas, catalogo, existentes, rev.sistema_mixto === true);
  const antes = new Map(existentes.map((e) => [e.id, e]));
  const cambianSku = plan.actualizar.filter((a) => antes.get(a.id)?.sku !== a.sku).map((a) => ({ item: antes.get(a.id)?.ml_item_id, antes: antes.get(a.id)?.sku, despues: a.sku }));
  const conSku = new Set(existentes.filter((e) => e.sku).map((e) => `${e.ml_item_id}|${e.ml_variation_id ?? 0}`));
  const distintos: string[] = [];
  const muestra = items.filter((_, i) => i % Math.max(1, Math.floor(items.length / 15)) === 0);
  for (const it of muestra) {
    const u = await get<typeof it>(`/items/${it.id}?attributes=${CAMPOS}`);
    if (JSON.stringify(u.body && vinculosDeItem(u.body)) !== JSON.stringify(vinculosDeItem(it))) distintos.push(it.id);
  }
  return {
    ok: true, revendedor: rev.nickname, en_ml: lista?.ids.length, pedidas: ids.length, leidas: items.length,
    nuevas: plan.nuevas.length, nuevas_con_sku: plan.nuevas.filter((n) => n.sku).map((n) => ({ item: n.ml_item_id, sku: n.sku, estado: n.estado_ml })),
    actualizar: plan.actualizar.length, sin_cambios: plan.sin_cambios, cambian_sku: cambianSku,
    pendientes: pendientes.length, pendientes_hoy_vinculadas: pendientes.filter((p) => conSku.has(`${p.ml_item_id}|${p.ml_variation_id ?? 0}`)).length,
    muestra: muestra.length, distintos_de_a_una: distintos,
  };
}

type Rev = Revendedor & { sistema_mixto?: boolean | null };

const revendedoresActivos = () => leerTodo<Rev>("rev_revendedores", COLUMNAS_REVENDEDOR + ",sistema_mixto", "id", (q) => q.eq("estado", "activo"));

async function guardarEstado(fila: Json): Promise<void> {
  const { error } = await supabase.from("rev_sync_estado").upsert(fila, { onConflict: "clave" });
  if (error) throw new Error(`rev_sync_estado: ${error.message}`);
}

async function publicarResumen(revs: Rev[]): Promise<void> {
  const { data, error } = await supabase.from("rev_sync_estado").select("clave,ultimo_at,resultado,detalle").like("clave", "vinculacion%");
  if (error) throw new Error(`rev_sync_estado: ${error.message}`);
  const filas = (data ?? []) as FilaEstado[];
  const anterior = filas.find((f) => f.clave === "vinculacion")?.ultimo_at ?? null;
  await guardarEstado(resumirVinculacion(revs, filas.filter((f) => f.clave.startsWith(PREFIJO)), new Date(), anterior));
}

const urlFuncion = (token: string, revId: number) => `${Deno.env.get("SUPABASE_URL")}/functions/v1/rev-vincular?t=${encodeURIComponent(token)}&r=${revId}`;

/** El trabajo de una llamada: una tanda de un revendedor. Si falta, lanza la siguiente; si terminó (o falló), guarda su
 *  resultado y rehace el resumen. */
async function procesar(rev: Rev, revs: Rev[], token: string, anterior: Paso | null): Promise<void> {
  const t0 = Date.now();
  let catalogoTam = 0;
  let inicio = anterior?.inicio ?? t0;
  let resultado: Json;
  try {
    const catalogo = new Map<string, string>();
    for (const c of await leerTodo<{ sku: string }>("rev_catalogo", "sku", "sku", (q) => q.eq("habilitado", true))) {
      catalogo.set(normSku(c.sku), c.sku);
    }
    catalogoTam = catalogo.size;
    const paso = await hacerTanda(rev, catalogo, anterior, t0 + TIEMPO_MAXIMO_MS);
    inicio = paso.inicio;
    if (falta(paso)) {
      const r = await fetch(urlFuncion(token, rev.id), { method: "POST", body: JSON.stringify(paso) });
      await r.body?.cancel();
      if (!r.ok) throw new Error(`no se pudo seguir con la tanda siguiente: HTTP ${r.status}`);
      return;
    }
    resultado = { revendedor: rev.nickname, ok: true, publicaciones_en_ml: paso.total, truncado: paso.truncado, ...paso.cuentas };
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
      detalle: { catalogo: catalogoTam, segundos: Math.round((Date.now() - inicio) / 100) / 10, resultado },
    });
    await publicarResumen(revs);
  } catch (e) {
    console.error(`rev-vincular ${rev.ml_user_id}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Lanza una llamada por revendedor activo. Antes rehace el resumen: si las corridas anteriores se cortaron, se nota. */
async function repartir(token: string, revs: Rev[]): Promise<Json> {
  await publicarResumen(revs);
  const noLanzados: string[] = [];
  await Promise.all(revs.map(async (rev) => {
    try {
      const r = await fetch(urlFuncion(token, rev.id), { method: "POST" });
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
    if (url.searchParams.get("simular")) return responder(await simular(rev, Number(url.searchParams.get("desde")) || 0));
    // Se contesta ya y se sigue de fondo: nadie queda esperando y no corre el límite de espera de la respuesta.
    // Sin cuerpo es el comienzo de la cuenta; con cuerpo, la continuación de la tanda anterior.
    const cuerpo = await req.text();
    const tarea = procesar(rev, revs, token, cuerpo ? JSON.parse(cuerpo) as Paso : null);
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
