// supabase/functions/rev-tn/index.ts
//
// Revendedores en Tienda Nube (10/12/2026). Una sola función, módulo aislado del de Mercado Libre:
//   GET  /conectar?i=…   → con una invitación vigente (rev_tn_invitaciones), manda al revendedor a autorizar la app.
//   GET  /callback       → Tienda Nube vuelve con un código: se canjea por el token de la tienda, se guarda en
//                           rev_tn_tiendas y se registran los avisos. No se recorre ni se copia la tienda: solo se
//                           vincula lo que el revendedor publica desde su panel (fase 2).
//   POST /webhooks       → avisos firmados de Tienda Nube. Producto vinculado cambiado/borrado → se sueltan las variantes
//                           que ya no existen (los productos no vinculados ni se leen). App desinstalada → la tienda queda
//                           'desinstalada'. Ventas (fase 3, 14/12/2026): se anotan en rev_tn_avisos y se registran en
//                           rev_ordenes (canal 'tn') igual que las de ML; /sync reintenta las que fallaron.
//   POST /panel/coincidencias | /panel/vincular | /panel/desvincular → desde el portal: el revendedor busca productos de
//                           su tienda con SKU del catálogo y elige cuáles vincular (nunca por defecto, regla del usuario).
//   POST /panel/publicar → crea un producto del catálogo en la tienda del revendedor y lo deja vinculado.
//   POST /panel/marca {marca} → guarda "Tu marca" (reemplaza a Pret en lo que publica). /panel/aplicar-marca {desde}
//                        → la aplica a lo ya publicado desde acá.
//   POST /sync?t=…       → manda el stock que cambió (rev_tn_stock_pendiente): solo stock, nunca precio, 50 variantes
//                           por llamada. La dispara pg_cron SOLO si hay algo pendiente (rev-tn-stock-5min).
//
// Eficiencia: el stock no se vuelve a leer de Ecomm-App (sale de rev_stock_ofrecido, que llena rev-sync); nada se
// recorre por hora; cada venta/producto cuesta una lectura.
//
// Secrets: TN_REV_APP_ID, TN_REV_CLIENT_SECRET (app privada del portal de Partners, distribución "Para tus clientes").
// Nunca escribe en las tiendas de Pret ni de Laván: solo en tiendas conectadas por revendedores.

import { createClient } from "jsr:@supabase/supabase-js@2";
import { tieneSistema } from "../_shared/acceso.ts";
import { esCodigo, huella } from "../_shared/rev_invitacion.ts";
import { clasificarCancelada, nuevoEstadoParaExistente } from "../rev-ordenes/logic.ts";
import { despachadaTN, esAvisoDeVenta, estadoOrdenTN, lineasVentaTN, type OrdenTN } from "./ventas_logic.ts";
import { coincidencias, confirmadas, crearState, datosTienda, firmaValida, invitacionDelState, llamadasDeStock, norm, type FilaPublicar, aplicarPrecios, cambiosDeMarca, marcaTienda, fotosDeVariantes, productoParaPublicar, type Pendiente, type ProductoTN, type Vinculo, variantesQueYaNoEstan } from "./logic.ts";

const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const APP_ID = Deno.env.get("TN_REV_APP_ID") ?? "";
const SECRET = Deno.env.get("TN_REV_CLIENT_SECRET") ?? "";
const BASE_FN = `${Deno.env.get("SUPABASE_URL")}/functions/v1/rev-tn`;
const API_VERSION = "2025-03"; // PATCH /products/stock-price está documentado en esta versión
const PORTAL = "https://clientes-pret.github.io/ecommerce-bi/revendedores/tiendanube.html";
const USER_AGENT = "PretAHomeRevendedores (info@pretahome.com)";
// Avisos que se registran en cada tienda. Las ventas quedan registradas desde ya (fase 3 las va a usar) y hoy se ignoran.
const AVISOS = ["product/updated", "product/deleted", "app/uninstalled", "order/paid", "order/cancelled"];

type Json = Record<string, unknown>;
const dormir = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const esperarFondo = (p: Promise<unknown>) => {
  const er = (globalThis as unknown as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime;
  if (er) er.waitUntil(p); else p.catch(() => {});
};

// ── Cliente de la API de Tienda Nube ─────────────────────────────────────────────────────────────────────────────
interface Tienda { store_id: number; token: string; revendedor_id: number; location_id: string | null; marca?: string | null }

/** Llamada a la tienda del revendedor. Ante 429 espera lo que pide Tienda Nube y reintenta (hasta 3 veces). */
async function tn(t: Tienda, metodo: string, ruta: string, cuerpo?: unknown): Promise<{ status: number; data: unknown }> {
  for (let intento = 0; ; intento++) {
    const r = await fetch(`https://api.tiendanube.com/${API_VERSION}/${t.store_id}${ruta}`, {
      method: metodo,
      headers: { Authentication: `bearer ${t.token}`, "User-Agent": USER_AGENT, "Content-Type": "application/json; charset=utf-8" },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    if (r.status === 429 && intento < 3) {
      await dormir(Math.min(10_000, Number(r.headers.get("x-rate-limit-reset")) || 1500));
      continue;
    }
    let data: unknown = null;
    try { data = await r.json(); } catch { /* sin cuerpo */ }
    return { status: r.status, data };
  }
}

async function tiendaActiva(storeId: number): Promise<Tienda | null> {
  const { data } = await supabase.from("rev_tn_tiendas").select("store_id,token,revendedor_id,location_id").eq("store_id", storeId).eq("estado", "activa").maybeSingle();
  return (data as Tienda | null) ?? null;
}

// ── Vínculos ────────────────────────────────────────────────────────────────────────────────────────────────────
// Solo se vincula lo que el revendedor publica desde su panel (fase 2) o vincula a mano: nunca por coincidir el SKU y
// nunca recorriendo la tienda (regla del usuario, 10/12/2026). Acá solo se limpian vínculos de variantes que ya no existen.

async function estado(clave: string, resultado: string, detalle: Json) {
  await supabase.from("rev_sync_estado").upsert({ clave, ultimo_at: new Date().toISOString(), resultado, detalle }, { onConflict: "clave" });
}

// ── Conectar ────────────────────────────────────────────────────────────────────────────────────────────────────
function escapar(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}
function pagina(titulo: string, mensaje: string, status = 200): Response {
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapar(titulo)}</title><style>body{font-family:system-ui,sans-serif;max-width:480px;margin:15vh auto;padding:0 20px;text-align:center;color:#222}
h1{font-size:22px}p{color:#555;line-height:1.5}</style></head><body><h1>${escapar(titulo)}</h1><p>${escapar(mensaje)}</p></body></html>`;
  return new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
}
const sinInvitacion = () => pagina("Este link ya no sirve", "Los links para conectar sirven una sola vez y vencen. Generá uno nuevo desde «Mi Tienda Nube» en tu portal de revendedor.", 403);

async function conectar(url: URL): Promise<Response> {
  if (!APP_ID || !SECRET) return pagina("Todavía no está listo", "Falta configurar la aplicación. Avisale a Pret a Home.", 503);
  const codigo = url.searchParams.get("i") ?? "";
  if (!esCodigo(codigo)) return sinInvitacion();
  const { data: inv } = await supabase.from("rev_tn_invitaciones").select("id")
    .eq("huella", await huella(codigo)).is("usada_at", null).gt("vence_at", new Date().toISOString()).maybeSingle();
  if (!inv) return sinInvitacion();
  const destino = new URL(`https://www.tiendanube.com/apps/${APP_ID}/authorize`);
  destino.searchParams.set("state", await crearState(Number(inv.id), SECRET));
  return Response.redirect(destino.toString(), 302);
}

async function registrarAvisos(t: Tienda) {
  const r = await tn(t, "GET", "/webhooks");
  const ya = new Set(Array.isArray(r.data) ? (r.data as { event: string; url: string }[]).filter((w) => w.url === `${BASE_FN}/webhooks`).map((w) => w.event) : []);
  for (const ev of AVISOS.filter((e) => !ya.has(e))) {
    const c = await tn(t, "POST", "/webhooks", { event: ev, url: `${BASE_FN}/webhooks` });
    if (c.status >= 300) console.error(`webhook ${ev} tienda ${t.store_id} -> ${c.status}`);
  }
}

async function callback(url: URL): Promise<Response> {
  if (!APP_ID || !SECRET) return pagina("Todavía no está listo", "Falta configurar la aplicación.", 503);
  const code = url.searchParams.get("code") ?? "";
  const invitacion = code ? await invitacionDelState(url.searchParams.get("state") ?? "", SECRET) : null;
  if (!invitacion) return pagina("El link venció", "Volvé a abrir el link que te pasaron para conectar tu tienda.", 400);

  const r = await fetch("https://www.tiendanube.com/apps/authorize/token", {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT },
    body: JSON.stringify({ client_id: APP_ID, client_secret: SECRET, grant_type: "authorization_code", code }),
  });
  const tok = r.ok ? await r.json().catch(() => null) : null;
  const storeId = Number(tok?.user_id ?? tok?.store_id);
  if (!tok?.access_token || !Number.isFinite(storeId)) {
    console.error(`TN token -> ${r.status} ${String(tok?.error ?? "").slice(0, 200)}`);
    return pagina("No se pudo conectar", "Tienda Nube no aceptó la conexión. Probá de nuevo en unos minutos.", 502);
  }

  // La invitación se gasta de una sola vez; si dos personas abren el mismo link entra solo la primera.
  const ahora = new Date().toISOString();
  const { data: gastada } = await supabase.from("rev_tn_invitaciones").update({ usada_at: ahora, store_id: storeId })
    .eq("id", invitacion).is("usada_at", null).gt("vence_at", ahora).select("revendedor_id");
  const revId = Number(gastada?.[0]?.revendedor_id);
  if (!revId) return sinInvitacion();
  const liberar = async (motivo: string) => {
    console.error("rev-tn callback:", motivo);
    await supabase.from("rev_tn_invitaciones").update({ usada_at: null, store_id: null }).eq("id", invitacion);
  };

  // Una tienda es de un solo revendedor.
  const { data: previa } = await supabase.from("rev_tn_tiendas").select("revendedor_id").eq("store_id", storeId).maybeSingle();
  if (previa && Number(previa.revendedor_id) !== revId) {
    await liberar(`tienda ${storeId} ya es de otro revendedor`);
    return pagina("Esta tienda ya está conectada", "La tienda ya está conectada a otra cuenta de revendedor. Hablá con Pret a Home.", 409);
  }
  const t: Tienda = { store_id: storeId, token: tok.access_token, revendedor_id: revId, location_id: null };
  const info = datosTienda((await tn(t, "GET", "/store?fields=name,original_domain,domains")).data as never);
  // `sincroniza` no se toca: al reconectar se respeta lo que había elegido el administrador (nuevas arrancan apagadas).
  const { error } = await supabase.from("rev_tn_tiendas").upsert({
    revendedor_id: revId, store_id: storeId, token: tok.access_token, scopes: tok.scope ?? null,
    nombre: info.nombre, url: info.url, estado: "activa", conectado_at: ahora, actualizado_at: ahora,
  }, { onConflict: "store_id" });
  if (error) {
    await liberar(error.message);
    return pagina("No se pudo guardar", "La conexión funcionó pero no pudimos guardarla. Avisá a Pret a Home.", 500);
  }
  esperarFondo(registrarAvisos(t).catch((e) => console.error("avisos:", e instanceof Error ? e.message : e)));
  // Vuelve al portal ("Mi Tienda Nube"), donde elige qué publicar.
  return new Response(null, { status: 302, headers: { Location: `${PORTAL}?conectada=1` } });
}

// ── Avisos ──────────────────────────────────────────────────────────────────────────────────────────────────────
async function aviso(req: Request): Promise<Response> {
  const cuerpo = await req.text();
  if (!await firmaValida(cuerpo, req.headers.get("x-linkedstore-hmac-sha256"), SECRET)) return new Response("firma", { status: 401 });
  let a: { store_id?: number; event?: string; id?: number } = {};
  try { a = JSON.parse(cuerpo); } catch { return new Response("ok"); }
  const storeId = Number(a.store_id), id = Number(a.id), ev = String(a.event ?? "");
  // Privacidad (store/redact, customers/redact, customers/data_request): no guardamos datos de compradores.
  if (!Number.isFinite(storeId) || ev.startsWith("customers/") || ev === "store/redact") return new Response("ok");

  if (ev === "app/uninstalled") {
    await supabase.from("rev_tn_tiendas").update({ estado: "desinstalada", actualizado_at: new Date().toISOString() }).eq("store_id", storeId);
    return new Response("ok");
  }
  if (esAvisoDeVenta(ev) && Number.isFinite(id)) {
    // Se anota primero (si el proceso falla, /sync lo reintenta) y se contesta ya: Tienda Nube espera respuesta en 3 s.
    const { error } = await supabase.from("rev_tn_avisos").upsert(
      { store_id: storeId, order_id: id, evento: ev, recibido_at: new Date().toISOString(), procesado_at: null, intentos: 0, error: null, resultado: null },
      { onConflict: "store_id,order_id" },
    );
    if (error) { console.error("aviso venta:", error.message); return new Response("error", { status: 500 }); } // que Tienda Nube reintente
    esperarFondo(procesarAvisoVenta(storeId, id));
    return new Response("ok");
  }
  if (!ev.startsWith("product/") || !Number.isFinite(id)) return new Response("ok");

  // Solo importan los productos vinculados: si no hay ninguno, no se lee nada.
  const { data: vinc } = await supabase.from("rev_tn_publicaciones").select("variant_id,sku,vinculo").eq("store_id", storeId).eq("product_id", id);
  if (!vinc?.length) return new Response("ok");
  // Tienda Nube espera respuesta en 3 s: se contesta ya y el producto se lee en segundo plano.
  esperarFondo((async () => {
    const soltar = (ids?: number[]) => {
      let q = supabase.from("rev_tn_publicaciones").delete().eq("store_id", storeId).eq("product_id", id);
      if (ids) q = q.in("variant_id", ids);
      return q;
    };
    try {
      if (ev === "product/deleted") { await soltar(); return; }
      const t = await tiendaActiva(storeId);
      if (!t) return;
      const r = await tn(t, "GET", `/products/${id}?fields=id,variants`);
      if (r.status === 404) await soltar();
      else if (r.status === 200) {
        const bajas = variantesQueYaNoEstan(r.data as ProductoTN, vinc as Vinculo[]);
        if (bajas.length) await soltar(bajas);
      } else console.error(`producto ${id} tienda ${storeId} -> ${r.status}`);
    } catch (e) {
      console.error("aviso producto:", e instanceof Error ? e.message : e);
    }
  })());
  return new Response("ok");
}

// ── Ventas (fase 3) ─────────────────────────────────────────────────────────────────────────────────────────────
const MAX_INTENTOS_VENTA = 5;

/** Lee la orden en Tienda Nube (nunca se confía en el aviso) y la registra / actualiza en rev_ordenes. */
async function registrarVenta(storeId: number, orderId: number): Promise<Json> {
  const { data: tRow } = await supabase.from("rev_tn_tiendas").select("store_id,token,revendedor_id,location_id,estado").eq("store_id", storeId).maybeSingle();
  if (!tRow) return { ignorada: "tienda desconocida" };
  const t = tRow as Tienda & { estado: string };
  const r = await tn(t, "GET", `/orders/${orderId}`);
  if (r.status === 404) return { ignorada: "la orden no existe" };
  if (r.status !== 200 || !r.data) throw new Error(`Tienda Nube /orders -> ${r.status}`);
  const orden = r.data as OrdenTN;
  const nuevo = estadoOrdenTN(orden);
  if (!nuevo) return { sin_pago: true };

  const { data: vinc, error: ev } = await supabase.from("rev_tn_publicaciones").select("variant_id,sku").eq("store_id", storeId)
    .in("variant_id", (orden.products ?? []).map((l) => Number(l.variant_id)).filter(Number.isFinite));
  if (ev) throw new Error(`vínculos: ${ev.message}`);
  const lineas = lineasVentaTN(orden, new Map(((vinc ?? []) as { variant_id: number; sku: string }[]).map((v) => [Number(v.variant_id), v.sku])));

  const { data: exData, error: exErr } = await supabase.from("rev_ordenes").select("id,sku,estado").eq("canal", "tn").eq("tn_store_id", storeId).eq("ml_order_id", orden.id);
  if (exErr) throw new Error(`rev_ordenes: ${exErr.message}`);
  const existentes = new Map(((exData ?? []) as { id: number; sku: string; estado: string }[]).map((e) => [norm(e.sku), e]));
  const res = { registradas: 0, canceladas: 0, lineas_ajenas: (orden.products ?? []).length - lineas.length };
  const ahora = new Date().toISOString();

  for (const l of lineas) {
    if (existentes.has(norm(l.sku))) continue;
    if (nuevo === "cancelada") continue; // nunca se vio como venta: no hay nada que cancelar
    const { error } = await supabase.from("rev_ordenes").insert({
      revendedor_id: t.revendedor_id, canal: "tn", tn_store_id: storeId, ml_order_id: orden.id, tn_numero: orden.number ?? null,
      sku: l.sku, cantidad: l.cantidad, precio_unitario: l.precio_unitario, estado: "sombra",
      ...(orden.created_at ? { creado_at: orden.created_at } : {}),
    });
    if (error && error.code !== "23505") throw new Error(`rev_ordenes insert: ${error.message}`);
    if (!error) res.registradas++;
  }
  if (nuevo === "cancelada") {
    // Todas las filas de la orden (aunque la variante se haya desvinculado después de vender).
    for (const ex of existentes.values()) {
      const cambio = nuevoEstadoParaExistente(ex.estado, "cancelada");
      if (!cambio) continue;
      const { error } = await supabase.from("rev_ordenes").update({ estado: cambio, actualizado_at: ahora }).eq("id", ex.id);
      if (error) throw new Error(`rev_ordenes update: ${error.message}`);
      res.canceladas++;
    }
    // ¿El paquete había salido? Define cuándo vuelve el stock (una sola vez por fila), igual que en ML.
    const { data: canc, error: ce } = await supabase.from("rev_ordenes").select("id,entregado_at")
      .eq("canal", "tn").eq("tn_store_id", storeId).eq("ml_order_id", orden.id).eq("estado", "cancelada").is("reposicion", null);
    if (ce) throw new Error(`rev_ordenes: ${ce.message}`);
    const despachada = despachadaTN(orden);
    for (const c of (canc ?? []) as { id: number; entregado_at: string | null }[]) {
      const { error } = await supabase.from("rev_ordenes").update({ ...clasificarCancelada(c.entregado_at, despachada, true, despachada !== null), actualizado_at: ahora }).eq("id", c.id);
      if (error) throw new Error(`rev_ordenes reposicion: ${error.message}`);
    }
  }
  return res;
}

/** Procesa un aviso de venta anotado y deja el resultado (o el error, para reintentar). */
async function procesarAvisoVenta(storeId: number, orderId: number): Promise<boolean> {
  try {
    const resultado = await registrarVenta(storeId, orderId);
    await supabase.from("rev_tn_avisos").update({ procesado_at: new Date().toISOString(), error: null, resultado }).eq("store_id", storeId).eq("order_id", orderId);
    return true;
  } catch (e) {
    const mensaje = e instanceof Error ? e.message : String(e);
    console.error(`venta ${orderId} tienda ${storeId}: ${mensaje}`);
    const { data } = await supabase.from("rev_tn_avisos").select("intentos").eq("store_id", storeId).eq("order_id", orderId).maybeSingle();
    await supabase.from("rev_tn_avisos").update({ intentos: Number(data?.intentos ?? 0) + 1, error: mensaje.slice(0, 500) }).eq("store_id", storeId).eq("order_id", orderId);
    return false;
  }
}

/** Reintenta los avisos de venta que fallaron (o que quedaron a medias), con al menos 1 minuto de antigüedad. */
async function reintentarVentas(): Promise<Json> {
  const hace1 = new Date(Date.now() - 60_000).toISOString();
  const { data, error } = await supabase.from("rev_tn_avisos").select("store_id,order_id").is("procesado_at", null)
    .lt("intentos", MAX_INTENTOS_VENTA).lt("recibido_at", hace1).order("recibido_at").limit(50);
  if (error) throw new Error(`avisos: ${error.message}`);
  let ok = 0, fallas = 0;
  for (const a of (data ?? []) as { store_id: number; order_id: number }[]) (await procesarAvisoVenta(Number(a.store_id), Number(a.order_id))) ? ok++ : fallas++;
  return { ventas_reintentadas: ok, ventas_con_falla: fallas };
}

// ── Stock ───────────────────────────────────────────────────────────────────────────────────────────────────────
async function sync(): Promise<Json> {
  const t0 = Date.now();
  const { data, error } = await supabase.rpc("rev_tn_stock_pendiente");
  if (error) throw new Error(`pendientes: ${error.message}`);
  const todos = (data ?? []) as (Pendiente & { en_vivo: boolean })[];
  const vivos = todos.filter((p) => p.en_vivo);
  const porTienda = new Map<number, Pendiente[]>();
  for (const p of vivos) porTienda.set(p.store_id, [...(porTienda.get(p.store_id) ?? []), p]);

  const res = { tiendas: porTienda.size, a_enviar: vivos.length, en_sombra: todos.length - vivos.length, enviadas: 0, fallidas: 0, llamadas: 0 } as Json & Record<string, number>;
  for (const [storeId, lista] of porTienda) {
    const t = await tiendaActiva(storeId);
    if (!t) { res.fallidas += lista.length; continue; }
    const ok: Json[] = [];
    for (const l of llamadasDeStock(lista, t.location_id)) {
      const r = await tn(t, "PATCH", "/products/stock-price", l.cuerpo);
      res.llamadas++;
      const conf = r.status === 200 ? confirmadas(r.data, l.variantes) : [];
      if (r.status !== 200) console.error(`stock tienda ${storeId} -> ${r.status} ${JSON.stringify(r.data).slice(0, 300)}`);
      for (const v of conf) ok.push({ store_id: storeId, variant_id: v.variant_id, cantidad: v.nueva });
      res.fallidas += l.variantes.length - conf.length;
      if (r.status === 401) break; // token inválido (app desinstalada sin aviso): no insistir con esta tienda
    }
    if (ok.length) {
      const { error: e } = await supabase.rpc("rev_tn_marcar_enviado", { p: ok });
      if (e) throw new Error(`marcar enviado: ${e.message}`);
      res.enviadas += ok.length;
    }
  }
  Object.assign(res, await reintentarVentas());
  res.segundos = Math.round((Date.now() - t0) / 100) / 10;
  await estado("tn_stock", res.fallidas || res.ventas_con_falla ? "con_fallas" : "ok", res);
  return { ok: true, ...res };
}

// ── Panel: vincular por SKU, solo cuando el revendedor lo pide ───────────────────────────────────────────────────
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

/** Tienda del que llama: el revendedor logueado en el portal, o el administrador indicando `revendedor_id`. */
async function tiendaDelPanel(req: Request, b: Json): Promise<Tienda | Response> {
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: u } = jwt ? await supabase.auth.getUser(jwt) : { data: null };
  if (!u?.user) return json({ error: "Tu sesión venció: volvé a entrar." }, 401);
  const { data: vin } = await supabase.from("rev_usuarios").select("revendedor_id").eq("user_id", u.user.id).maybeSingle();
  let revId = Number(vin?.revendedor_id);
  if (!vin) {
    const { data: perfil } = await supabase.from("cc_perfiles").select("rol,sistemas").eq("id", u.user.id).maybeSingle();
    if (!tieneSistema(perfil, "revendedores")) return json({ error: "Tu usuario no tiene acceso." }, 403);
    revId = Number(b.revendedor_id);
  }
  if (vin) {
    const { data: r } = await supabase.from("rev_revendedores").select("tiendanube").eq("id", revId).maybeSingle();
    if (!r?.tiendanube) return json({ error: "Tienda Nube todavía no está habilitada para tu cuenta." }, 403);
  }
  const { data: t } = await supabase.from("rev_tn_tiendas").select("store_id,token,revendedor_id,location_id,marca")
    .eq("revendedor_id", revId).eq("estado", "activa").order("id").limit(1).maybeSingle();
  if (!t) return json({ error: "No hay una Tienda Nube conectada a esta cuenta." }, 409);
  return t as Tienda;
}

async function skusDelCatalogo(skus: string[]): Promise<Set<string>> {
  const unicos = [...new Set(skus.map((s) => s.trim()).filter(Boolean))];
  if (!unicos.length) return new Set();
  const { data, error } = await supabase.rpc("rev_tn_skus_catalogo", { p: unicos });
  if (error) throw new Error(`catálogo: ${error.message}`);
  return new Set(((data ?? []) as string[]).map(norm));
}

type ProductoPanel = Parameters<typeof coincidencias>[0][number];

/** "Buscar productos con el mismo SKU": recorre la tienda (de a 200, solo nombre y variantes) SOLO cuando se pide. */
async function buscarCoincidencias(t: Tienda) {
  const { data: ya } = await supabase.from("rev_tn_publicaciones").select("variant_id").eq("store_id", t.store_id);
  const vinculadas = new Set(((ya ?? []) as { variant_id: number }[]).map((v) => Number(v.variant_id)));
  const out = [];
  for (let pagina = 1; pagina <= 200; pagina++) {
    const r = await tn(t, "GET", `/products?page=${pagina}&per_page=200&fields=id,name,variants`);
    if (r.status === 404) break; // página después de la última
    if (r.status !== 200 || !Array.isArray(r.data)) throw new Error(`Tienda Nube no respondió (productos página ${pagina}: ${r.status}).`);
    const productos = r.data as ProductoPanel[];
    const catalogo = await skusDelCatalogo(productos.flatMap((p) => (p.variants ?? []).map((v) => String(v.sku ?? ""))));
    out.push(...coincidencias(productos, catalogo, vinculadas));
    if (productos.length < 200) break;
  }
  return { coincidencias: out, ya_vinculadas: vinculadas.size };
}

/** Vincula las variantes elegidas. No confía en lo que manda el navegador: relee esos productos en la tienda (de a 30)
 *  y vincula solo las variantes que existen y cuyo SKU es del catálogo. */
async function vincularElegidas(t: Tienda, b: Json) {
  const pedidas = (Array.isArray(b.variantes) ? b.variantes : []) as { product_id: number; variant_id: number }[];
  const quiero = new Set(pedidas.map((v) => Number(v.variant_id)));
  const productos = [...new Set(pedidas.map((v) => Number(v.product_id)).filter(Number.isFinite))];
  if (!productos.length) return { vinculadas: 0 };
  const leidos: ProductoPanel[] = [];
  for (let i = 0; i < productos.length; i += 30) {
    const r = await tn(t, "GET", `/products?ids=${productos.slice(i, i + 30).join(",")}&per_page=30&fields=id,name,variants`);
    if (r.status !== 200 || !Array.isArray(r.data)) throw new Error(`Tienda Nube no respondió (${r.status}).`);
    leidos.push(...(r.data as ProductoPanel[]));
  }
  const catalogo = await skusDelCatalogo(leidos.flatMap((p) => (p.variants ?? []).map((v) => String(v.sku ?? ""))));
  const filas = coincidencias(leidos, catalogo, new Set()).filter((c) => quiero.has(c.variant_id)).map((c) => ({
    revendedor_id: t.revendedor_id, store_id: t.store_id, product_id: c.product_id, variant_id: c.variant_id, sku: c.sku, vinculo: "manual",
  }));
  if (filas.length) {
    // ignoreDuplicates: lo que ya estaba vinculado (publicado desde el panel o a mano) no se pisa.
    const { error } = await supabase.from("rev_tn_publicaciones").upsert(filas, { onConflict: "store_id,variant_id", ignoreDuplicates: true });
    if (error) throw new Error(error.message);
  }
  return { vinculadas: filas.length, descartadas: quiero.size - filas.length };
}

async function desvincular(t: Tienda, b: Json) {
  const ids = (Array.isArray(b.variant_ids) ? b.variant_ids : []).map(Number).filter(Number.isFinite);
  if (!ids.length) return { desvinculadas: 0 };
  const { data, error } = await supabase.from("rev_tn_publicaciones").delete().eq("store_id", t.store_id).in("variant_id", ids).select("id");
  if (error) throw new Error(error.message);
  return { desvinculadas: data?.length ?? 0 };
}

/** "Publicar en mi Tienda Nube": crea UN producto (con todas sus variantes del catálogo) en la tienda del revendedor y
 *  deja sus variantes vinculadas ('creada'). Datos desde la base (rev_tn_para_publicar): no se lee la tienda de Pret.
 *  Para no duplicar: si alguno de esos SKU ya está vinculado en su tienda, o ya existe un producto suyo con ese SKU, no
 *  se crea nada (en ese caso, "Buscar productos con el mismo SKU"). */
async function publicar(t: Tienda, b: Json) {
  const grupo = String(b.grupo ?? "");
  if (!grupo) throw new Error("Falta el producto.");
  const { data, error } = await supabase.rpc("rev_tn_para_publicar", { p_rev: t.revendedor_id, p_grupo: grupo });
  if (error) throw new Error(error.message);
  const base = (data ?? []) as FilaPublicar[];
  if (!base.length) throw new Error("Ese producto ya no está en el catálogo.");
  // Precio: el que elige el revendedor (o el sugerido), nunca debajo del mínimo de Pret a Home.
  const { data: mins } = await supabase.from("rev_catalogo").select("sku,precio_minimo").in("sku", base.map((f) => f.sku)).not("precio_minimo", "is", null);
  const minimos = new Map(((mins ?? []) as { sku: string; precio_minimo: number }[]).map((m) => [m.sku.trim().toLowerCase(), Number(m.precio_minimo)]));
  const ap = aplicarPrecios(base, (b.precios ?? undefined) as Record<string, unknown> | undefined, minimos);
  if ("error" in ap) return json({ error: ap.error }, 400);
  const filas = ap.filas;
  const skus = filas.map((f) => f.sku);
  const { data: ya } = await supabase.from("rev_tn_publicaciones").select("sku").eq("store_id", t.store_id).in("sku", skus);
  if (ya?.length) return json({ error: `Ya está en tu tienda (${(ya as { sku: string }[]).map((x) => x.sku).join(", ")}).` }, 409);
  const existe = await tn(t, "GET", `/products/sku/${encodeURIComponent(skus[0])}`);
  if (existe.status === 200) return json({ error: `Ya tenés en tu tienda un producto con el SKU ${skus[0]}: vinculalo con "Buscar productos con el mismo SKU".` }, 409);
  const r = await tn(t, "POST", "/products", productoParaPublicar(filas, t.marca ?? null));
  if (r.status !== 201 && r.status !== 200) {
    console.error(`publicar ${grupo} tienda ${t.store_id} -> ${r.status}`, JSON.stringify(r.data).slice(0, 500));
    throw new Error(`Tienda Nube no aceptó el producto (${r.status}): ${JSON.stringify(r.data).slice(0, 200)}`);
  }
  const prod = r.data as { id: number; images?: { id: number; position?: number }[]; variants?: { id: number; sku?: string | null }[] };
  // Cada color con su foto, como en la tienda de Pret (una llamada por variante, solo al publicar). Si falla, el
  // producto queda igual publicado con todas las fotos.
  for (const a of fotosDeVariantes(filas, prod.images ?? [], prod.variants ?? [])) {
    const rv = await tn(t, "PUT", `/products/${prod.id}/variants/${a.variant_id}`, { image_id: a.image_id });
    if (rv.status !== 200) console.error(`foto variante ${a.variant_id} -> ${rv.status}`);
  }
  const stockDe = new Map(filas.map((f) => [norm(f.sku), Math.max(0, Math.floor(f.stock || 0))]));
  const ahora = new Date().toISOString();
  const vinc = (prod.variants ?? []).filter((v) => v.sku && stockDe.has(norm(String(v.sku)))).map((v) => ({
    revendedor_id: t.revendedor_id, store_id: t.store_id, product_id: Number(prod.id), variant_id: Number(v.id), sku: String(v.sku).trim(),
    vinculo: "creada", ultima_cantidad_enviada: stockDe.get(norm(String(v.sku))), ultimo_envio_at: ahora,
  }));
  if (vinc.length) {
    const { error: e2 } = await supabase.from("rev_tn_publicaciones").upsert(vinc, { onConflict: "store_id,variant_id" });
    if (e2) throw new Error(`Se creó el producto ${prod.id} pero no se pudo vincular: ${e2.message}`);
  }
  return json({ ok: true, product_id: prod.id, variantes: vinc.length });
}

/** "Tu marca": la guarda para la tienda conectada. Vacío = volver a publicar con la marca de Pret a Home. */
async function guardarMarca(t: Tienda, b: Json) {
  const m = marcaTienda(b.marca);
  if (!m.ok) return json({ error: m.error }, 400);
  const { error } = await supabase.from("rev_tn_tiendas").update({ marca: m.marca, actualizado_at: new Date().toISOString() }).eq("store_id", t.store_id);
  if (error) throw new Error(error.message);
  return json({ ok: true, marca: m.marca });
}

/** Cambia la marca en los productos que se publicaron DESDE ACÁ (vínculo 'creada'; nunca los que cargó él y vinculó
 *  por SKU). Lee cada producto como está hoy y cambia solo las menciones a Pret. De a tandas por tiempo: devuelve
 *  `siguiente` para seguir (Tienda Nube permite ~2 pedidos por segundo). */
async function aplicarMarca(t: Tienda, b: Json) {
  if (!t.marca) return json({ error: "Primero guardá tu marca." }, 400);
  const { data, error } = await supabase.from("rev_tn_publicaciones").select("product_id").eq("store_id", t.store_id).eq("vinculo", "creada");
  if (error) throw new Error(error.message);
  const productos = [...new Set(((data ?? []) as { product_id: number }[]).map((x) => Number(x.product_id)))].sort((a, c) => a - c);
  const fin = Date.now() + 90_000;
  let i = Math.max(0, Math.floor(Number(b.desde) || 0)), cambiados = 0, iguales = 0;
  const errores: string[] = [];
  for (; i < productos.length && Date.now() < fin; i++) {
    const id = productos[i];
    const r = await tn(t, "GET", `/products/${id}?fields=id,name,description,brand`);
    if (r.status === 404) { iguales++; continue; } // lo borró de su tienda
    if (r.status !== 200) { errores.push(`producto ${id}: ${r.status}`); continue; }
    const cuerpo = cambiosDeMarca(r.data as never, t.marca);
    if (!cuerpo) { iguales++; continue; }
    const u = await tn(t, "PUT", `/products/${id}`, cuerpo);
    if (u.status === 200) cambiados++;
    else { console.error(`marca producto ${id} tienda ${t.store_id} -> ${u.status}`, JSON.stringify(u.data).slice(0, 300)); errores.push(`producto ${id}: ${u.status}`); }
  }
  return json({ ok: true, total: productos.length, cambiados, iguales, errores, siguiente: i < productos.length ? i : null });
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const ruta = url.pathname.replace(/\/+$/, "");
  if (ruta.includes("/panel/")) {
    if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
    try {
      const b = (await req.json().catch(() => ({}))) as Json;
      const t = await tiendaDelPanel(req, b);
      if (t instanceof Response) return t;
      if (ruta.endsWith("/panel/coincidencias")) return json(await buscarCoincidencias(t));
      if (ruta.endsWith("/panel/vincular")) return json(await vincularElegidas(t, b));
      if (ruta.endsWith("/panel/desvincular")) return json(await desvincular(t, b));
      if (ruta.endsWith("/panel/publicar")) return await publicar(t, b);
      if (ruta.endsWith("/panel/marca")) return await guardarMarca(t, b);
      if (ruta.endsWith("/panel/aplicar-marca")) return await aplicarMarca(t, b);
      return json({ error: "No encontrado" }, 404);
    } catch (e) {
      return json({ error: e instanceof Error ? e.message : String(e) }, 500);
    }
  }
  try {
    if (req.method === "GET" && ruta.endsWith("/conectar")) return await conectar(url);
    if (req.method === "GET" && ruta.endsWith("/callback")) return await callback(url);
    if (req.method === "POST" && ruta.endsWith("/webhooks")) return await aviso(req);
    if (req.method === "POST" && ruta.endsWith("/sync")) {
      // Mismo token de disparo que el resto de las funciones de revendedores (Vault); falla cerrada.
      const { data: okTok, error } = await supabase.rpc("rev_sync_token_valido", { p: url.searchParams.get("t") ?? "" });
      if (error || okTok !== true) return new Response("No autorizado", { status: 401 });
      return new Response(JSON.stringify(await sync()), { headers: { "Content-Type": "application/json" } });
    }
    return new Response("No encontrado", { status: 404 });
  } catch (e) {
    const mensaje = e instanceof Error ? e.message : String(e);
    console.error("rev-tn:", mensaje);
    if (ruta.endsWith("/sync")) await estado("tn_stock", "error", { mensaje }).catch(() => {});
    return new Response(JSON.stringify({ ok: false, error: mensaje }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
});
