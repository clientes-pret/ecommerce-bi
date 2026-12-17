// supabase/functions/ingreso-api/index.ts
//
// API de «Ingreso de mercadería» (reposicion/dashboard/ingreso/, 17/12/2026): la persona del depósito cuenta lo que
// llegó y se suma solo al stock de Ecomm-App (depósito 1083), con las fotos del remito. Lo que todavía no existe en
// Ecomm-App (la API no crea productos ni variantes) queda «pendiente de alta» y se carga con un toque cuando alguien
// lo crea.
//
// Entrada: con la cuenta de Google del ecosistema (sesión de Supabase en Authorization: Bearer), dueño, admin o con el
// sistema «ingreso» tildado en Usuarios y accesos (17/12/2026, pedido del usuario; antes era la contraseña del
// depósito). Quien cuenta = cc_perfiles.nombre. Mueve stock con ECOMMAPP_TOKEN (scope
// inventario:mover_stock) y la misma rutina que revendedores (_shared/descuento.ts: Idempotency-Key, reintento con la
// misma clave ante 5xx). Rutas:
//   GET  /ingresar                        valida la sesión y devuelve el nombre
//   GET  /buscar?q=                       productos de Ecomm-App agrupados (stock del depósito)
//   POST /ingresos                        guarda el ingreso (idempotente por client_id) y sus fotos
//   POST /ingresos/:id/cargar             suma en Ecomm-App lo que falta (por tandas; el celular repite hasta terminar)
//   GET  /ingresos?dias=7  /ingresos/:id  historial y detalle (fotos con link firmado de 14 días)
//   GET  /pendientes                      pendientes de alta con las variantes de Ecomm-App que pueden ser
//   POST /pendientes/:item/cargar {sku}   suma el pendiente en ese SKU
//   POST /pendientes/:item/descartar      lo saca de pendientes (se contó por error)
//   POST /ingresos/:id/borrar {restar}    lo saca del historial; con restar, antes resta en Ecomm-App lo que sumó

import { createClient } from "jsr:@supabase/supabase-js@2";
import { moverStock } from "../_shared/descuento.ts";
import { tieneSistema } from "../_shared/acceso.ts";
import {
  armarResultados, candidatosAlta, claveItem, estadoIngreso, estadoTrasMovimiento, motivoIngreso,
  type Pendiente, type ProductoEcomm,
} from "./logic.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey",
};
const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const ECOMM_TOKEN = Deno.env.get("ECOMMAPP_TOKEN") ?? "";
const DEPOSITO = Number(Deno.env.get("INGRESO_WAREHOUSE_ID") ?? 1083);
const ECOMM = "https://admin.ecomm-app.com/api/v3/public/inventario";
const BUCKET = "ingreso-fotos";
const LINK_SEG = 14 * 24 * 3600;

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });
// Quién llama: null = sin sesión válida; { ok: false } = sesión sin el sistema.
const QUIEN = new WeakMap<Request, string>();
async function quienLlama(req: Request): Promise<{ ok: boolean; nombre: string } | null> {
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) return null;
  const { data } = await supabase.auth.getUser(token);
  const u = data.user;
  if (!u) return null;
  const { data: p } = await supabase.from("cc_perfiles").select("nombre,rol,sistemas").eq("id", u.id).maybeSingle();
  const nombre = String(p?.nombre || u.email?.split("@")[0] || "").slice(0, 60);
  return { ok: tieneSistema(p, "ingreso"), nombre };
}
const quienDe = (req: Request) => QUIEN.get(req) || "depósito";

// ─── Ecomm-App (lectura) ─────────────────────────────────────────────────────

async function ecomm(path: string, init?: RequestInit): Promise<Record<string, unknown>> {
  for (let i = 0; i < 3; i++) {
    const r = await fetch(`${ECOMM}${path}`, { ...init, headers: { Authorization: `Bearer ${ECOMM_TOKEN}`, "Content-Type": "application/json", ...(init?.headers ?? {}) } });
    if (r.status === 429 || r.status >= 500) { await new Promise((ok) => setTimeout(ok, (Number(r.headers.get("Retry-After")) || 2) * 1000)); continue; }
    const cuerpo = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Ecomm-App ${r.status}: ${(cuerpo as { error?: { code?: string } }).error?.code ?? ""}`);
    return cuerpo as Record<string, unknown>;
  }
  throw new Error("Ecomm-App no responde. Probá de nuevo en un rato.");
}

async function buscarEcomm(q: string, limite = 20): Promise<ProductoEcomm[]> {
  const p = new URLSearchParams({ q, limit: String(limite), warehouse_id: String(DEPOSITO) });
  const r = await ecomm(`/productos?${p}`);
  return ((r.data as { items?: ProductoEcomm[] })?.items ?? []);
}

async function consultarSkus(skus: string[]): Promise<ProductoEcomm[]> {
  if (!skus.length) return [];
  const r = await ecomm("/productos/consulta", { method: "POST", body: JSON.stringify({ skus: skus.slice(0, 100), warehouse_id: DEPOSITO }) });
  return ((r.data as { items?: ProductoEcomm[] })?.items ?? []);
}

// ─── Fotos ───────────────────────────────────────────────────────────────────

function deDataUrl(d: string): { bytes: Uint8Array; tipo: string } | null {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(d ?? "");
  if (!m) return null;
  const bin = atob(m[2]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  if (bytes.length > 6_000_000) return null;
  return { bytes, tipo: m[1] };
}

async function subirFoto(ruta: string, dataUrl: string): Promise<string | null> {
  const f = deDataUrl(dataUrl);
  if (!f) return null;
  const { error } = await supabase.storage.from(BUCKET).upload(ruta, f.bytes, { contentType: f.tipo, upsert: true });
  if (error) { console.error("foto", ruta, error.message); return null; }
  return ruta;
}

async function links(rutas: (string | null | undefined)[]): Promise<Record<string, string>> {
  const lista = [...new Set(rutas.filter((r): r is string => !!r))];
  if (!lista.length) return {};
  const { data } = await supabase.storage.from(BUCKET).createSignedUrls(lista, LINK_SEG);
  const out: Record<string, string> = {};
  for (const x of data ?? []) if (x.path && x.signedUrl) out[x.path] = x.signedUrl;
  return out;
}

// ─── Rutas ───────────────────────────────────────────────────────────────────

async function getBuscar(url: URL) {
  const q = (url.searchParams.get("q") ?? "").trim();
  if (q.length < 2) return json({ productos: [] });
  let items = await buscarEcomm(q);
  // Un SKU escrito entero que la búsqueda por texto no trae (pasa con caracteres raros): se consulta exacto.
  if (!items.length && /^\S+$/.test(q)) items = await consultarSkus([q]);
  return json({ productos: armarResultados(items, q, DEPOSITO) });
}

interface ItemEntrada {
  tipo: "existente" | "variante_nueva" | "producto_nuevo"; sku?: string; nombre: string; variante?: string; codigo_madre?: string;
  skus_conocidos?: string[]; cantidad: number; por_caja?: number; foto?: string;
}

async function postIngreso(req: Request) {
  const b = await req.json() as { client_id: string; proveedor?: string; items: ItemEntrada[]; fotos?: string[] };
  const quien = quienDe(req);
  if (!b?.client_id || !/^[A-Za-z0-9-]{8,64}$/.test(b.client_id)) return json({ error: "Falta el identificador del ingreso." }, 400);
  const items = (b.items ?? []).filter((i) => Number.isInteger(i.cantidad) && i.cantidad > 0 && String(i.nombre ?? "").trim());
  if (!items.length) return json({ error: "No hay nada contado." }, 400);
  if (items.some((i) => !["existente", "variante_nueva", "producto_nuevo"].includes(i.tipo) || (i.tipo === "existente" && !i.sku))) {
    return json({ error: "Hay un producto mal armado. Volvé a contarlo." }, 400);
  }

  // Mismo client_id = mismo ingreso (el celular lo reenvía si se cortó la señal): no se duplica.
  const { data: ya } = await supabase.from("ingresos").select("id").eq("client_id", b.client_id).maybeSingle();
  if (ya) return json({ id: ya.id, repetido: true });

  const { data: ing, error } = await supabase.from("ingresos")
    .insert({ client_id: b.client_id, quien, proveedor: (b.proveedor ?? "").trim().slice(0, 80) || null }).select("id").single();
  if (error) {
    const { data: otro } = await supabase.from("ingresos").select("id").eq("client_id", b.client_id).maybeSingle();
    if (otro) return json({ id: otro.id, repetido: true });
    throw new Error(error.message);
  }
  const id = ing.id as number;

  const filas = items.map((i) => ({
    ingreso_id: id, tipo: i.tipo, sku: (i.sku ?? "").trim() || null, nombre: i.nombre.trim().slice(0, 200),
    variante: (i.variante ?? "").trim().slice(0, 120) || null, codigo_madre: (i.codigo_madre ?? "").trim() || null,
    skus_conocidos: i.tipo === "variante_nueva" ? (i.skus_conocidos ?? []).slice(0, 300) : null,
    cantidad: i.cantidad, por_caja: i.por_caja && i.por_caja > 1 ? i.por_caja : null,
    estado: i.tipo === "existente" ? "a_cargar" : "pendiente_alta",
    sku_cargado: i.tipo === "existente" ? (i.sku ?? "").trim() : null,
  }));
  const { data: creadas, error: e2 } = await supabase.from("ingreso_items").insert(filas).select("id");
  if (e2) { await supabase.from("ingresos").delete().eq("id", id); throw new Error(e2.message); }

  // Fotos: remito (1 o más hojas) y la de cada producto nuevo. Si una falla, el ingreso sigue (se avisa).
  const fotos: string[] = [];
  let fallidas = 0;
  for (const [n, d] of (b.fotos ?? []).slice(0, 8).entries()) {
    const r = await subirFoto(`${id}/remito-${n + 1}.jpg`, d);
    if (r) fotos.push(r); else fallidas++;
  }
  if (fotos.length) await supabase.from("ingresos").update({ fotos }).eq("id", id);
  for (const [n, it] of items.entries()) {
    if (!it.foto || it.tipo === "existente") continue;
    const itemId = (creadas ?? [])[n]?.id;
    const r = itemId ? await subirFoto(`${id}/producto-${itemId}.jpg`, it.foto) : null;
    if (r) await supabase.from("ingreso_items").update({ foto: r }).eq("id", itemId); else fallidas++;
  }
  return json({ id, fotos_fallidas: fallidas });
}

async function postCargar(id: number) {
  const { data: ing } = await supabase.from("ingresos").select("id,quien,proveedor").eq("id", id).maybeSingle();
  if (!ing) return json({ error: "No existe ese ingreso." }, 404);
  const { data: pend } = await supabase.from("ingreso_items").select("id,sku,cantidad").eq("ingreso_id", id).eq("estado", "a_cargar").order("id").limit(40);
  const inicio = Date.now();
  for (const it of pend ?? []) {
    if (Date.now() - inicio > 45_000) break; // el resto en la próxima llamada del celular
    const clave = claveItem(id, it.id);
    const m = await moverStock(ECOMM_TOKEN, { sku: it.sku, cantidad: it.cantidad, warehouseId: DEPOSITO, clave, motivo: motivoIngreso(id, ing.quien, ing.proveedor) });
    const t = estadoTrasMovimiento(m.res, m.codigoError);
    const despues = m.res.resultado === "aplicada" ? (m.res.stockDespues ?? null) : null;
    await supabase.from("ingreso_items").update({
      estado: t.estado, detalle: t.detalle, ecomm_clave: clave, ecomm_respuesta: m.cuerpo, stock_despues: despues,
      ...(t.estado === "cargado" ? { cargado_at: new Date().toISOString(), cargado_por: ing.quien } : {}),
    }).eq("id", it.id).eq("estado", "a_cargar");
    if (t.estado === "a_cargar") break; // Ecomm-App pidió esperar: el celular vuelve a llamar
  }
  return await responderIngreso(id, true);
}

// Borrar un ingreso pasado. Con restar=true primero resta en Ecomm-App lo que se había sumado (cada línea con su
// propia clave: reintentar no resta dos veces). Si alguna resta no se puede (ej. ya se vendió y quedaría negativo),
// no se borra y se avisa cuáles; lo que sí se restó queda marcado.
async function postBorrar(id: number, req: Request) {
  const { restar } = await req.json().catch(() => ({})) as { restar?: boolean };
  const quien = quienDe(req);
  const { data: ing } = await supabase.from("ingresos").select("id,borrado_at").eq("id", id).maybeSingle();
  if (!ing) return json({ error: "No existe ese ingreso." }, 404);
  if (ing.borrado_at) return json({ ok: true, ya: true });
  if (restar) {
    const { data: its } = await supabase.from("ingreso_items").select("id,sku,sku_cargado,nombre,variante,cantidad,estado,restado_at")
      .eq("ingreso_id", id).in("estado", ["cargado", "cargado_alta"]).is("restado_at", null).order("id");
    const fallidos: string[] = [];
    for (const it of its ?? []) {
      const sku = it.sku_cargado || it.sku;
      const m = await moverStock(ECOMM_TOKEN, { sku, cantidad: -it.cantidad, warehouseId: DEPOSITO, clave: `ingreso-borrar-${it.id}`, motivo: `Ingreso de mercadería #${id} borrado por ${quien}` });
      if (m.res.resultado === "aplicada" || m.res.resultado === "aplicada_parcial") { // parcial: restó hasta dejarlo en 0
        await supabase.from("ingreso_items").update({ restado_at: new Date().toISOString(), restado_respuesta: m.cuerpo }).eq("id", it.id);
      } else {
        const t = estadoTrasMovimiento(m.res, m.codigoError);
        fallidos.push(`${it.nombre}${it.variante ? " " + it.variante : ""} (${sku}): ${t.detalle ?? "Ecomm-App no respondió"}`);
      }
    }
    if (fallidos.length) return json({ error: "No se pudo restar todo en Ecomm-App, así que el ingreso no se borró.", fallidos }, 409);
  }
  await supabase.from("ingreso_items").update({ estado: "descartado", detalle: `Ingreso borrado por ${quien}` }).eq("ingreso_id", id).eq("estado", "pendiente_alta");
  await supabase.from("ingresos").update({ borrado_at: new Date().toISOString(), borrado_por: quien, stock_restado: !!restar }).eq("id", id);
  return json({ ok: true });
}

async function responderIngreso(id: number, actualizarEstado = false) {
  const { data: ing } = await supabase.from("ingresos").select("*").eq("id", id).maybeSingle();
  if (!ing) return json({ error: "No existe ese ingreso." }, 404);
  const { data: items } = await supabase.from("ingreso_items")
    .select("id,tipo,sku,nombre,variante,codigo_madre,cantidad,por_caja,foto,estado,sku_cargado,stock_despues,detalle,cargado_at")
    .eq("ingreso_id", id).order("id");
  const estados = (items ?? []).filter((i) => i.tipo === "existente").map((i) => i.estado);
  const estado = estadoIngreso(estados);
  if (actualizarEstado && estado !== ing.estado) {
    await supabase.from("ingresos").update({ estado, ...(estado !== "cargando" ? { cargado_at: new Date().toISOString() } : {}) }).eq("id", id);
    ing.estado = estado;
  }
  const l = await links([...(ing.fotos ?? []), ...(items ?? []).map((i) => i.foto)]);
  return json({
    ingreso: { ...ing, fotos: (ing.fotos ?? []).map((r: string) => l[r]).filter(Boolean) },
    items: (items ?? []).map((i) => ({ ...i, foto: i.foto ? l[i.foto] ?? null : null })),
    restantes: estados.filter((e) => e === "a_cargar").length,
  });
}

async function getIngresos(url: URL) {
  const dias = Math.min(60, Math.max(1, Number(url.searchParams.get("dias") ?? 7)));
  const desde = new Date(Date.now() - dias * 86400_000).toISOString();
  const { data: ings } = await supabase.from("ingresos").select("id,quien,proveedor,creado_at,estado,fotos").gte("creado_at", desde).is("borrado_at", null).order("id", { ascending: false }).limit(100);
  const ids = (ings ?? []).map((i) => i.id);
  const { data: items } = ids.length
    ? await supabase.from("ingreso_items").select("ingreso_id,tipo,cantidad,estado").in("ingreso_id", ids)
    : { data: [] as { ingreso_id: number; tipo: string; cantidad: number; estado: string }[] };
  return json({
    ingresos: (ings ?? []).map((i) => {
      const its = (items ?? []).filter((x) => x.ingreso_id === i.id);
      return {
        id: i.id, quien: i.quien, proveedor: i.proveedor, creado_at: i.creado_at, estado: i.estado, fotos: (i.fotos ?? []).length,
        productos: its.length, unidades: its.reduce((s, x) => s + x.cantidad, 0),
        pendientes_alta: its.filter((x) => x.estado === "pendiente_alta").length,
      };
    }),
  });
}

async function getPendientes() {
  const { data: its } = await supabase.from("ingreso_items")
    .select("id,ingreso_id,tipo,sku,nombre,variante,codigo_madre,skus_conocidos,cantidad,foto,ingresos(creado_at,quien,proveedor)")
    .eq("estado", "pendiente_alta").order("id").limit(30);
  const l = await links((its ?? []).map((i) => i.foto));
  const cache = new Map<string, ReturnType<typeof armarResultados>>();
  const buscar = async (q: string) => {
    if (!cache.has(q)) cache.set(q, armarResultados(await buscarEcomm(q, 10).catch(() => []), q, DEPOSITO));
    return cache.get(q)!;
  };
  const out = [];
  for (const it of its ?? []) {
    let productos: ReturnType<typeof armarResultados> = [];
    if (it.tipo === "variante_nueva" && it.codigo_madre) productos = await buscar(it.codigo_madre);
    else if (it.sku) productos = armarResultados(await consultarSkus([it.sku]).catch(() => []), it.sku, DEPOSITO);
    if (it.tipo === "producto_nuevo" && !productos.length) productos = await buscar(it.nombre.split(/\s+/).slice(0, 3).join(" "));
    const ing = it.ingresos as unknown as { creado_at: string; quien: string; proveedor: string | null } | null;
    out.push({
      id: it.id, ingreso_id: it.ingreso_id, tipo: it.tipo, sku: it.sku, nombre: it.nombre, variante: it.variante,
      codigo_madre: it.codigo_madre, cantidad: it.cantidad, foto: it.foto ? l[it.foto] ?? null : null,
      creado_at: ing?.creado_at ?? null, quien: ing?.quien ?? null, proveedor: ing?.proveedor ?? null,
      candidatos: candidatosAlta(it as Pendiente, productos),
    });
  }
  return json({ pendientes: out });
}

async function postPendienteCargar(itemId: number, req: Request) {
  const { sku } = await req.json() as { sku?: string };
  const quien = quienDe(req);
  if (!sku) return json({ error: "Elegí el producto de Ecomm-App." }, 400);
  const { data: it } = await supabase.from("ingreso_items").select("id,ingreso_id,cantidad,estado,ingresos(proveedor)").eq("id", itemId).maybeSingle();
  if (!it) return json({ error: "No existe ese pendiente." }, 404);
  if (it.estado !== "pendiente_alta") return json({ error: "Ya se cargó o se descartó." }, 409);
  const existe = (await consultarSkus([sku])).flatMap((p) => p.variants).find((v) => v.sku.toUpperCase() === sku.toUpperCase());
  if (!existe) return json({ error: "Ese SKU no está en Ecomm-App." }, 400);
  if (existe.is_combo) return json({ error: "Es un combo: no se le puede cargar stock." }, 400);
  const clave = claveItem(it.ingreso_id, it.id, true);
  const prov = (it.ingresos as unknown as { proveedor: string | null } | null)?.proveedor;
  const m = await moverStock(ECOMM_TOKEN, { sku: existe.sku, cantidad: it.cantidad, warehouseId: DEPOSITO, clave, motivo: motivoIngreso(it.ingreso_id, quien, prov) });
  const t = estadoTrasMovimiento(m.res, m.codigoError);
  const ok = t.estado === "cargado";
  await supabase.from("ingreso_items").update({
    ecomm_clave: clave, ecomm_respuesta: m.cuerpo, sku_cargado: existe.sku, detalle: t.detalle,
    ...(ok ? { estado: "cargado_alta", cargado_at: new Date().toISOString(), cargado_por: quien, stock_despues: m.res.resultado === "aplicada" ? m.res.stockDespues ?? null : null } : {}),
  }).eq("id", itemId).eq("estado", "pendiente_alta");
  return json(ok ? { ok: true } : { error: t.detalle ?? "No se pudo cargar." }, ok ? 200 : 502);
}

async function postPendienteDescartar(itemId: number, req: Request) {
  const { motivo } = await req.json().catch(() => ({})) as { motivo?: string };
  const { error } = await supabase.from("ingreso_items")
    .update({ estado: "descartado", detalle: `Descartado por ${quienDe(req)}${motivo ? `: ${String(motivo).slice(0, 200)}` : ""}` })
    .eq("id", itemId).eq("estado", "pendiente_alta");
  if (error) throw new Error(error.message);
  return json({ ok: true });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const q = await quienLlama(req).catch((e) => { console.error("No se pudo validar la sesión", e); return null; });
  if (!q) return json({ error: "Tenés que entrar con tu cuenta." }, 401);
  if (!q.ok) return json({ error: "Tu cuenta no tiene acceso a Ingreso de mercadería." }, 403);
  QUIEN.set(req, q.nombre);
  const url = new URL(req.url);
  const path = url.pathname.replace(/^.*\/ingreso-api/, "") || "/";
  try {
    let m: RegExpMatchArray | null;
    if (req.method === "GET" && path === "/ingresar") return json({ ok: true, deposito: DEPOSITO, quien: q.nombre });
    if (req.method === "GET" && path === "/buscar") return await getBuscar(url);
    if (req.method === "POST" && path === "/ingresos") return await postIngreso(req);
    if (req.method === "GET" && path === "/ingresos") return await getIngresos(url);
    if ((m = path.match(/^\/ingresos\/(\d+)$/)) && req.method === "GET") return await responderIngreso(Number(m[1]));
    if ((m = path.match(/^\/ingresos\/(\d+)\/cargar$/)) && req.method === "POST") return await postCargar(Number(m[1]));
    if ((m = path.match(/^\/ingresos\/(\d+)\/borrar$/)) && req.method === "POST") return await postBorrar(Number(m[1]), req);
    if (req.method === "GET" && path === "/pendientes") return await getPendientes();
    if ((m = path.match(/^\/pendientes\/(\d+)\/cargar$/)) && req.method === "POST") return await postPendienteCargar(Number(m[1]), req);
    if ((m = path.match(/^\/pendientes\/(\d+)\/descartar$/)) && req.method === "POST") return await postPendienteDescartar(Number(m[1]), req);
    return json({ error: "Ruta no encontrada" }, 404);
  } catch (err) {
    console.error(err);
    return json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
});
