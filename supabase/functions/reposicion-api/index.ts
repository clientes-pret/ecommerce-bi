// supabase/functions/reposicion-api/index.ts
//
// Gateway único de la app de Reposición. El frontend (reposicion/dashboard/,
// hosteado gratis en GitHub Pages) nunca ve el service_role_key — le pega a
// esta función, que valida la sesión del usuario del panel (dueño o
// administrador) o la contraseña compartida (ver auth.ts) y adentro usa el
// service_role_key para leer/escribir en Postgres. SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY los inyecta Supabase
// automáticamente en cada Edge Function; APP_SHARED_PASSWORD hay que
// setearlo a mano una vez (ver reposicion/SETUP.md).

import { createClient } from "jsr:@supabase/supabase-js@2";
import { autorizado, type Consultas } from "./auth.ts";
import { claveValida, diasValidos, hastaFecha, type Respuesta, ultimas } from "./hoy.ts";
import { aplicarVivo, type Deposito, type Full, leerEcomm, normSku } from "./stock_vivo.ts";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-App-Password, Authorization",
};

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

const APP_PASSWORD = Deno.env.get("APP_SHARED_PASSWORD") ?? "";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

const consultas: Consultas = {
  usuario: async (token) => (await supabase.auth.getUser(token)).data.user?.id ?? null,
  perfil: async (id) => (await supabase.from("cc_perfiles").select("rol,sistemas").eq("id", id).maybeSingle()).data,
};

// ─── Helpers de agregación ──────────────────────────────────────────────────

// deno-lint-ignore no-explicit-any
type QueryBuilder = any;

/** Trae TODAS las filas de una tabla, paginando con .range() — el cliente de
 * Supabase corta en 1000 filas por default si no se pagina explícitamente, y
 * ya tenemos tablas (repo_productos, repo_calculo_semanal) por encima de eso. */
async function selectAll(
  table: string,
  build: (q: QueryBuilder) => QueryBuilder,
  pageSize = 1000,
): Promise<Record<string, unknown>[]> {
  let from = 0;
  const all: Record<string, unknown>[] = [];
  while (true) {
    const { data, error } = await build(supabase.from(table).select("*")).range(from, from + pageSize - 1);
    if (error) throw error;
    all.push(...(data ?? []));
    if (!data || data.length < pageSize) break;
    from += pageSize;
  }
  return all;
}

// repo_calculo_semanal y repo_stock_snapshot son historial que crece ~8.500
// filas/día (una fila por SKU por corrida de cron) — traer la tabla entera acá
// (como antes, vía selectAll paginado de a 1000) significaba ~283 llamadas
// REST secuenciales en cada carga del tablero, empeorando cada semana que
// pasa. repo_calculo_semanal_latest()/repo_stock_snapshot_latest() son RPCs
// (ver supabase/migrations/20260914181008_latest_por_sku_rpc.sql) que hacen el
// "quedarme con la fila más nueva de cada SKU" directo en Postgres con un
// loose index scan en vez de leer cada fila del historial.
//
// El RPC igual hay que paginarlo (PostgREST corta en 1000 filas por
// default incluso llamando a una función — confirmado a mano: sin range()
// devuelve 1000 filas fijas sin avisar, ni error ni truncamiento visible).
// Además, ese límite de PostgREST solo respeta el header Range en pedidos
// GET, no POST (el método que usa .rpc() por default) — por eso { get: true }
// acá abajo. Con eso, 9 llamadas de ~0.3s c/u (8.500 filas) en vez de ~241.
async function rpcSelectAll(fn: string, pageSize = 1000): Promise<Record<string, unknown>[]> {
  let from = 0;
  const all: Record<string, unknown>[] = [];
  while (true) {
    const { data, error } = await supabase.rpc(fn, {}, { get: true }).range(from, from + pageSize - 1);
    if (error) throw error;
    all.push(...(data ?? []));
    if (!data || data.length < pageSize) break;
    from += pageSize;
  }
  return all;
}

async function latestCalculoPorSku() {
  const data = await rpcSelectAll("repo_calculo_semanal_latest");
  const bySku = new Map<string, Record<string, unknown>>();
  for (const row of data) bySku.set(row.sku as string, row);
  return bySku;
}

async function latestSnapshotPorSku() {
  const data = await rpcSelectAll("repo_stock_snapshot_latest");
  const bySku = new Map<string, Record<string, unknown>>();
  for (const row of data) bySku.set(row.sku as string, row);
  return bySku;
}

type PedidoAbierto = { destino: string; fecha: string | null; pedido_id: number };

async function pedidosAbiertosPorSku() {
  // Un pedido cancelado no debe contar como "ya solicitado" — sus items
  // quedan con recibido_completo=false para siempre (nunca se recibieron,
  // se canceló), así que sin este filtro un producto con el único pedido
  // cancelado quedaba escondido detrás de "Ocultar ya solicitados" como si
  // todavía tuviera un pedido en curso.
  // Además del destino se devuelve cuándo se hizo el pedido (repo_pedidos.creado_at):
  // el tablero lo muestra al pasar el mouse por el punto rojo de "ya solicitado".
  const pedidos = await selectAll("repo_pedidos", (q) => q.select("id,estado,creado_at").order("id", { ascending: true }));
  const idsCancelados = new Set(pedidos.filter((p) => p.estado === "cancelado").map((p) => p.id));
  const fechaDelPedido = new Map(pedidos.map((p) => [p.id, (p.creado_at as string) ?? null]));

  const data = await selectAll("repo_pedido_items", (q) => q.eq("recibido_completo", false).order("id", { ascending: true }));
  const bySku = new Map<string, PedidoAbierto[]>();
  for (const row of data) {
    if (idsCancelados.has(row.pedido_id)) continue;
    const lista = bySku.get(row.sku as string) ?? [];
    // Un pedido con varias líneas del mismo SKU/destino cuenta una sola vez.
    if (!lista.some((x) => x.pedido_id === row.pedido_id && x.destino === row.destino)) {
      lista.push({
        destino: row.destino as string,
        fecha: fechaDelPedido.get(row.pedido_id) ?? null,
        pedido_id: row.pedido_id as number,
      });
    }
    bySku.set(row.sku as string, lista);
  }
  return bySku;
}

// ─── Stock al instante (ver stock_vivo.ts) ──────────────────────────────────

const ECOMM_TOKEN = Deno.env.get("ECOMMAPP_TOKEN") ?? "";
const MINIMO_SKUS_ECOMM = 5000; // si vienen menos, algo anda mal: no se toca lo guardado

async function vivoPorSku<T>(tabla: string): Promise<Map<string, T>> {
  try {
    const filas = await selectAll(tabla, (q) => q.order("sku", { ascending: true }));
    return new Map(filas.map((f) => [normSku(f.sku), f as unknown as T]));
  } catch (e) {
    console.error(`${tabla}: se sigue con la foto diaria`, e); // el tablero no depende de esto
    return new Map();
  }
}

const hoyArgentina = () => new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);

async function actualizarStockDeposito() {
  if (!ECOMM_TOKEN) throw new Error("Falta ECOMMAPP_TOKEN");
  const { data: estado, error } = await supabase.from("repo_vivo_estado").select("*").eq("clave", "deposito").maybeSingle();
  if (error) throw error;
  const hace = (t: string | null | undefined) => (t ? Date.now() - Date.parse(t) : Infinity);
  if (hace(estado?.en_curso_at) < 150_000) return { ok: true, en_curso: true, actualizado_at: estado?.ultimo_ok_at ?? null };
  if (hace(estado?.ultimo_ok_at) < 60_000) return { ok: true, actualizado_at: estado?.ultimo_ok_at };

  const inicio = new Date().toISOString();
  const anotar = async (campos: Record<string, unknown>) => {
    const { error } = await supabase.from("repo_vivo_estado").upsert({ clave: "deposito", ...campos }, { onConflict: "clave" });
    if (error) throw error;
  };
  await anotar({ en_curso_at: inicio });
  try {
    const stock = await leerEcomm(ECOMM_TOKEN);
    if (stock.size < MINIMO_SKUS_ECOMM) throw new Error(`Ecomm-App devolvió solo ${stock.size} SKUs: no se actualiza`);
    const filas = [...stock].map(([sku, n]) => ({ sku, stock: n, actualizado_at: inicio }));
    for (let i = 0; i < filas.length; i += 1000) {
      const { error } = await supabase.from("repo_stock_vivo").upsert(filas.slice(i, i + 1000), { onConflict: "sku" });
      if (error) throw error;
    }
    // Lo que ya no está en Ecomm-App se borra: vuelve a mostrarse el dato de la foto diaria.
    const { error } = await supabase.from("repo_stock_vivo").delete().lt("actualizado_at", inicio);
    if (error) throw error;
    await anotar({ en_curso_at: null, ultimo_ok_at: inicio, resultado: `ok: ${stock.size} SKUs` });
    return { ok: true, actualizado_at: inicio, skus: stock.size };
  } catch (e) {
    await anotar({ en_curso_at: null, resultado: `error: ${e instanceof Error ? e.message : String(e)}` });
    throw e;
  }
}

// ─── Rutas de lectura ───────────────────────────────────────────────────────

async function getProductos(url: URL) {
  const soloDescontinuados = url.searchParams.get("descontinuados") === "true";
  const proveedorFiltro = url.searchParams.get("proveedor");

  // Las 4 consultas son independientes entre sí — antes `productos` se
  // esperaba sola y recién después arrancaban las otras tres en paralelo,
  // sumando el tiempo de ambas etapas en vez de superponerlas.
  const [productos, calculos, snapshots, abiertos, depositoVivo, fullVivo, rentabilidad] = await Promise.all([
    selectAll("repo_productos", (q) =>
      soloDescontinuados ? q.eq("descontinuado", true) : q.eq("descontinuado", false)
    ),
    latestCalculoPorSku(),
    latestSnapshotPorSku(),
    pedidosAbiertosPorSku(),
    vivoPorSku<Deposito>("repo_stock_vivo"),
    vivoPorSku<Full>("repo_full_vivo"),
    vivoPorSku<Record<string, unknown>>("repo_rentabilidad"), // si falla, el tablero sigue sin esa columna
  ]);
  const hoy = hoyArgentina();

  let rows = productos.map((p) => {
    const calc = calculos.get(p.sku as string) ?? {};
    const snap = snapshots.get(p.sku as string) ?? {};
    const proveedor = (p.proveedor_manual as string) || (p.proveedor_auto as string) || "Otros";
    const categoria = (p.categoria_manual as string) || (p.categoria_auto as string) || "Bazar";
    const fila = {
      ...p,
      proveedor,
      categoria,
      ...calc,
      stock_deposito_hoy: snap.stock_deposito ?? null,
      stock_full_pret_hoy: snap.stock_full_pret ?? null,
      stock_full_lavan_hoy: snap.stock_full_lavan ?? null,
      stock_actualizado_at: snap.captured_at ?? null,
      destinos_ya_solicitados: Array.from(new Set((abiertos.get(p.sku as string) ?? []).map((x) => x.destino))),
      pedidos_abiertos: abiertos.get(p.sku as string) ?? [],
      rentabilidad: rentabilidad.get(normSku(p.sku)) ?? null,
    };
    return aplicarVivo(fila, depositoVivo.get(normSku(p.sku)), fullVivo.get(normSku(p.sku)), hoy) as typeof fila;
  });

  if (proveedorFiltro) {
    rows = rows.filter((r) => r.proveedor === proveedorFiltro);
  }

  return json(rows);
}

async function getProveedores() {
  const data = await selectAll("repo_productos", (q) => q);
  const set = new Set<string>();
  for (const r of data) {
    set.add((r.proveedor_manual as string) || (r.proveedor_auto as string) || "Otros");
  }
  return json(Array.from(set).sort());
}

async function getPedidos() {
  const pedidos = await selectAll("repo_pedidos", (q) => q.order("creado_at", { ascending: false }));
  // Orden fijo: con más de 1000 líneas, paginar sin orden repite unas y pierde otras.
  const items = await selectAll("repo_pedido_items", (q) => q.order("id", { ascending: true }));
  // repo_pedido_items no guarda el nombre del producto (no hace falta para
  // la reconciliación) — se suma acá solo para poder re-generar el PDF del
  // pedido desde el historial sin tener que cargar todo el catálogo aparte.
  const productos = await selectAll("repo_productos", (q) => q.select("sku,nombre"));
  const nombrePorSku = new Map(productos.map((p) => [p.sku as string, p.nombre as string]));

  const result = pedidos.map((p) => {
    const suyos = items
      .filter((i) => i.pedido_id === p.id)
      .map((i) => ({ ...i, nombre: nombrePorSku.get(i.sku as string) ?? "" }));
    const recibidos = suyos.filter((i) => i.recibido_completo).length;
    return { ...p, total_items: suyos.length, items_recibidos: recibidos, items: suyos };
  });
  return json(result);
}

async function getQuiebres(url: URL) {
  const sku = url.searchParams.get("sku");
  const data = await selectAll("repo_quiebre_historial", (q) => {
    q = q.select("*,repo_productos(nombre)").order("fecha_quiebre", { ascending: false });
    return sku ? q.eq("sku", sku) : q;
  });
  // El nombre viene embebido por la FK repo_quiebre_historial.sku -> repo_productos.sku
  // (relación 1-a-1, PostgREST lo trae como objeto anidado) — se aplana acá para
  // que el frontend no tenga que desarmar la relación.
  const rows = data.map((r) => {
    const producto = r.repo_productos as { nombre?: string } | null;
    const { repo_productos: _omit, ...rest } = r;
    return { ...rest, nombre: producto?.nombre ?? null };
  });
  return json(rows);
}

async function getStockHistorial(url: URL) {
  const sku = url.searchParams.get("sku");
  if (!sku) return json({ error: "Falta ?sku=" }, 400);
  const { data, error } = await supabase
    .from("repo_stock_snapshot")
    .select("fecha, stock_deposito, stock_full_pret, stock_full_lavan")
    .eq("sku", sku)
    .order("fecha", { ascending: true });
  if (error) throw error;
  return json(data);
}

// ─── Rutas de escritura ─────────────────────────────────────────────────────

async function postProveedor(sku: string, req: Request) {
  const { proveedor } = await req.json();
  const { error } = await supabase
    .from("repo_productos")
    .update({ proveedor_manual: proveedor, updated_at: new Date().toISOString() })
    .eq("sku", sku);
  if (error) throw error;
  return json({ ok: true });
}

async function postCategoria(sku: string, req: Request) {
  const { categoria } = await req.json();
  const { error } = await supabase
    .from("repo_productos")
    .update({ categoria_manual: categoria, updated_at: new Date().toISOString() })
    .eq("sku", sku);
  if (error) throw error;
  return json({ ok: true });
}

async function postDescontinuar(sku: string, req: Request) {
  const { descontinuado, por } = await req.json();
  const body = descontinuado
    ? { descontinuado: true, descontinuado_at: new Date().toISOString(), descontinuado_por: por ?? null }
    : { descontinuado: false, descontinuado_at: null, descontinuado_por: null };
  const { error } = await supabase.from("repo_productos").update(body).eq("sku", sku);
  if (error) throw error;
  return json({ ok: true });
}

// "Fuera de temporada": oculta el producto del tablero (el filtro "Fuera de
// temporada" lo muestra). No toca el cálculo de reposición ni lo descontinúa.
async function postTemporada(sku: string, req: Request) {
  const { fuera_de_temporada, por } = await req.json();
  const body = fuera_de_temporada
    ? { fuera_de_temporada: true, fuera_de_temporada_at: new Date().toISOString(), fuera_de_temporada_por: por ?? null }
    : { fuera_de_temporada: false, fuera_de_temporada_at: null, fuera_de_temporada_por: null };
  const { error } = await supabase.from("repo_productos").update(body).eq("sku", sku);
  if (error) throw error;
  return json({ ok: true });
}

// En qué están expresadas las cantidades de TODO el pedido (no por línea).
const UNIDADES_MEDIDA = ["unidades", "bultos"];

// Texto a mano del título de la OC: sin espacios de más y con tope de largo; vacío = sin texto.
function textoTitulo(t: unknown): string | null {
  return typeof t === "string" && t.trim() ? t.trim().replace(/\s+/g, " ").slice(0, 120) : null;
}

// Cambia (o borra) el texto a mano del título de una OC ya hecha.
async function postTituloPedido(id: string, req: Request) {
  const { titulo_extra } = await req.json();
  const { error } = await supabase.from("repo_pedidos").update({ titulo_extra: textoTitulo(titulo_extra) }).eq("id", id);
  if (error) throw error;
  return json({ ok: true });
}

async function postPedido(req: Request) {
  const body = await req.json();
  const { proveedor, creado_por, notas, items, unidad_medida, titulo_extra } = body as {
    proveedor: string;
    creado_por: string;
    notas?: string;
    titulo_extra?: string; // texto a mano que se agrega al título de la OC
    unidad_medida?: string;
    items: { sku: string; destino: string; cantidad_pedida: number; cantidad_sugerida?: number }[];
  };
  if (!proveedor || !creado_por || !items?.length) {
    return json({ error: "Faltan proveedor, creado_por o items" }, 400);
  }
  if (unidad_medida !== undefined && !UNIDADES_MEDIDA.includes(unidad_medida)) {
    return json({ error: "unidad_medida debe ser 'unidades' o 'bultos'" }, 400);
  }

  const { data: pedido, error: pedidoError } = await supabase
    .from("repo_pedidos")
    .insert({
      proveedor, creado_por, notas: notas ?? null, unidad_medida: unidad_medida ?? "unidades",
      ...(textoTitulo(titulo_extra) ? { titulo_extra: textoTitulo(titulo_extra) } : {}),
    })
    .select()
    .single();
  if (pedidoError) throw pedidoError;

  const [snapshots, depositoVivo, fullVivo] = await Promise.all([
    latestSnapshotPorSku(),
    vivoPorSku<Deposito>("repo_stock_vivo"),
    vivoPorSku<Full>("repo_full_vivo"),
  ]);
  const columnaPorDestino: Record<string, string> = {
    deposito: "stock_deposito",
    full_pret: "stock_full_pret",
    full_lavan: "stock_full_lavan",
  };
  const filas = items.map((it) => {
    // El stock "al pedir" es el más nuevo que haya: la recepción se estima contra este número.
    const snap = aplicarVivo(
      { ...(snapshots.get(it.sku) ?? {}), stock_actualizado_at: snapshots.get(it.sku)?.captured_at ?? null },
      depositoVivo.get(normSku(it.sku)), fullVivo.get(normSku(it.sku)), hoyArgentina(),
    );
    const col = columnaPorDestino[it.destino];
    return {
      pedido_id: pedido.id,
      sku: it.sku,
      destino: it.destino,
      cantidad_pedida: it.cantidad_pedida,
      cantidad_sugerida: it.cantidad_sugerida ?? null,
      stock_al_pedir: col ? ((snap[`${col}_hoy`] ?? snap[col]) as number ?? 0) : 0,
    };
  });

  const { error: itemsError } = await supabase.from("repo_pedido_items").insert(filas);
  if (itemsError) throw itemsError;

  return json({ ok: true, pedido_id: pedido.id });
}

async function postCancelarPedido(id: string, req: Request) {
  const { por } = await req.json().catch(() => ({}));
  const { data: pedido, error: getError } = await supabase
    .from("repo_pedidos").select("estado").eq("id", id).maybeSingle();
  if (getError) throw getError;
  if (!pedido) return json({ error: "Pedido no encontrado" }, 404);
  if (pedido.estado === "recibido_completo") {
    return json({ error: "No se puede cancelar un pedido ya recibido completo" }, 400);
  }
  if (pedido.estado === "cancelado") {
    return json({ error: "El pedido ya está cancelado" }, 400);
  }
  const { error } = await supabase.from("repo_pedidos").update({
    estado: "cancelado",
    cancelado_at: new Date().toISOString(),
    cancelado_por: por ?? null,
  }).eq("id", id);
  if (error) throw error;
  return json({ ok: true });
}

// Pasa a otro proveedor lo pendiente de una OC (toda, o solo algunos SKU). La lógica vive en la base
// (prov_cambiar_proveedor): misma OC si nada llegó y se pasa entera; si no, OC nueva con lo pendiente.
// Con "asignar", esos productos además quedan asignados al proveedor nuevo para los pedidos que vengan.
async function postCambiarProveedor(id: string, req: Request) {
  const { proveedor, skus, asignar } = await req.json() as { proveedor?: string; skus?: string[] | null; asignar?: boolean };
  const destino = String(proveedor ?? "").trim();
  if (!destino || destino.length > 80) return json({ error: "Falta el proveedor nuevo" }, 400);
  if (skus != null && (!Array.isArray(skus) || !skus.length)) return json({ error: "skus tiene que ser una lista" }, 400);
  const { data, error } = await supabase.rpc("prov_cambiar_pedido", {
    p_pedido_id: Number(id), p_proveedor: destino, p_skus: skus ?? null, p_asignar: asignar === true,
  });
  if (error) return json({ error: error.message }, 400);
  return json({ ok: true, pedido_id: data });
}

async function patchPedidoItems(id: string, req: Request) {
  const { items, unidad_medida } = await req.json() as {
    items: { id: number; cantidad_pedida: number; destino?: string }[];
    unidad_medida?: string;
  };
  if (!items?.length && unidad_medida === undefined) return json({ error: "Falta items" }, 400);
  if (unidad_medida !== undefined && !UNIDADES_MEDIDA.includes(unidad_medida)) {
    return json({ error: "unidad_medida debe ser 'unidades' o 'bultos'" }, 400);
  }

  const { data: pedido, error: getError } = await supabase
    .from("repo_pedidos").select("estado").eq("id", id).maybeSingle();
  if (getError) throw getError;
  if (!pedido) return json({ error: "Pedido no encontrado" }, 404);
  if (pedido.estado !== "enviado") {
    return json({ error: "Solo se pueden editar cantidades de un pedido en estado 'enviado'" }, 400);
  }

  if (unidad_medida !== undefined) {
    const { error } = await supabase.from("repo_pedidos").update({ unidad_medida }).eq("id", id);
    if (error) throw error;
  }

  for (const it of items ?? []) {
    if (!(it.cantidad_pedida > 0)) continue;
    // El destino solo se puede corregir entre depósito y Full Pret a Home
    // (Casa Lavan no maneja stock Full hoy — ver core.py) — cualquier otro
    // valor se ignora en vez de dejar pasar un dato inconsistente.
    const body: Record<string, unknown> = { cantidad_pedida: it.cantidad_pedida };
    if (it.destino === "deposito" || it.destino === "full_pret") {
      body.destino = it.destino;
    }
    const { error } = await supabase.from("repo_pedido_items")
      .update(body)
      .eq("id", it.id).eq("pedido_id", id);
    if (error) throw error;
  }
  return json({ ok: true });
}

// "Pasar todo a Depósito" (Pedidos hechos): en un pedido 'enviado', cada línea de
// Full sin entregar se suma a la de Depósito del mismo SKU (y se borra), o pasa a
// ser de Depósito si ese SKU no tenía línea de Depósito. Lo ya recibido no se toca.
async function postTodoDeposito(id: string) {
  const { data: pedido, error: getError } = await supabase
    .from("repo_pedidos").select("estado").eq("id", id).maybeSingle();
  if (getError) throw getError;
  if (!pedido) return json({ error: "Pedido no encontrado" }, 404);
  if (pedido.estado !== "enviado") {
    return json({ error: "Solo se puede cambiar el destino de un pedido en estado 'enviado'" }, 400);
  }
  const { data: items, error } = await supabase.from("repo_pedido_items")
    .select("id,sku,destino,cantidad_pedida,cantidad_recibida,recibido_completo")
    .eq("pedido_id", id);
  if (error) throw error;
  const abierta = (i: { recibido_completo: boolean; cantidad_recibida: number | null }) =>
    !i.recibido_completo && !((i.cantidad_recibida ?? 0) > 0);
  let movidas = 0;
  for (const f of (items ?? []).filter((i) => i.destino !== "deposito" && abierta(i))) {
    const dep = (items ?? []).find((i) => i.sku === f.sku && i.destino === "deposito" && !i.recibido_completo);
    if (dep) {
      dep.cantidad_pedida += f.cantidad_pedida;
      const { error: e1 } = await supabase.from("repo_pedido_items")
        .update({ cantidad_pedida: dep.cantidad_pedida }).eq("id", dep.id).eq("pedido_id", id);
      if (e1) throw e1;
      const { error: e2 } = await supabase.from("repo_pedido_items").delete().eq("id", f.id).eq("pedido_id", id);
      if (e2) throw e2;
    } else {
      const { error: e3 } = await supabase.from("repo_pedido_items")
        .update({ destino: "deposito" }).eq("id", f.id).eq("pedido_id", id);
      if (e3) throw e3;
    }
    movidas++;
  }
  return json({ ok: true, movidas });
}

// Cierre manual de líneas ("✓ Recibido" en Pedidos). Las entregas las carga el
// usuario: la detección automática (reposicion/recepciones.py) solo sugiere.
async function postRecibirItems(id: string, req: Request) {
  const { item_ids } = await req.json() as { item_ids: number[] };
  if (!Array.isArray(item_ids) || !item_ids.length) return json({ error: "Falta item_ids" }, 400);

  const { data: pedido, error: getError } = await supabase
    .from("repo_pedidos").select("estado").eq("id", id).maybeSingle();
  if (getError) throw getError;
  if (!pedido) return json({ error: "Pedido no encontrado" }, 404);
  if (pedido.estado === "cancelado") return json({ error: "El pedido está cancelado" }, 400);

  const { data: items, error: itemsError } = await supabase
    .from("repo_pedido_items").select("id,cantidad_pedida,recibido_completo")
    .eq("pedido_id", id).in("id", item_ids);
  if (itemsError) throw itemsError;

  const ahora = new Date().toISOString();
  for (const it of items ?? []) {
    if (it.recibido_completo) continue;
    const { error } = await supabase.from("repo_pedido_items")
      .update({ cantidad_recibida: it.cantidad_pedida, recibido_completo: true, recibido_at: ahora })
      .eq("id", it.id).eq("pedido_id", id);
    if (error) throw error;
  }

  // Mismo criterio de estado que la reconciliación automática (daily_stock).
  const { data: todos, error: todosError } = await supabase
    .from("repo_pedido_items").select("recibido_completo,cantidad_recibida").eq("pedido_id", id);
  if (todosError) throw todosError;
  const nuevoEstado = (todos ?? []).every((i) => i.recibido_completo)
    ? "recibido_completo"
    : (todos ?? []).some((i) => i.recibido_completo || (i.cantidad_recibida ?? 0) > 0)
    ? "recibido_parcial"
    : pedido.estado;
  if (nuevoEstado !== pedido.estado) {
    const { error } = await supabase.from("repo_pedidos").update({ estado: nuevoEstado }).eq("id", id);
    if (error) throw error;
  }
  return json({ ok: true, estado: nuevoEstado });
}

// ─── Productos estrella ─────────────────────────────────────────────────────
// Grupos de productos que el dueño marca como prioritarios para reposición.
// Cada grupo = un prefijo de SKU (ej. "PAH-FTR" → todas las variantes de la
// funda de sillón) + un nombre para mostrar. Se guarda como una lista JSON en
// repo_settings (clave "grupos_estrella") — es config chica y compartida, no
// justifica una tabla propia.

const CLAVE_GRUPOS_ESTRELLA = "grupos_estrella";

async function getGruposEstrella() {
  const { data, error } = await supabase.from("repo_settings")
    .select("valor").eq("clave", CLAVE_GRUPOS_ESTRELLA).maybeSingle();
  if (error) throw error;
  return json(Array.isArray(data?.valor) ? data.valor : []);
}

async function putGruposEstrella(req: Request) {
  const body = await req.json();
  const lista = body?.grupos;
  if (!Array.isArray(lista) || lista.length > 200) {
    return json({ error: "grupos debe ser una lista de hasta 200 elementos" }, 400);
  }
  const grupos: { prefijo: string; nombre: string }[] = [];
  for (const g of lista) {
    const prefijo = String(g?.prefijo ?? "").trim().toUpperCase();
    const nombre = String(g?.nombre ?? "").trim() || prefijo;
    // Un prefijo muy corto ("P", "PA") agarraría media tabla — se exige un
    // mínimo para que un error de tipeo no marque medio catálogo como estrella.
    if (prefijo.length < 3 || prefijo.length > 60 || nombre.length > 120) {
      return json({ error: `Grupo inválido: "${prefijo}"` }, 400);
    }
    if (grupos.some((x) => x.prefijo === prefijo)) continue;
    grupos.push({ prefijo, nombre });
  }
  const { error } = await supabase.from("repo_settings")
    .upsert({ clave: CLAVE_GRUPOS_ESTRELLA, valor: grupos }, { onConflict: "clave" });
  if (error) throw error;
  return json(grupos);
}

// Ventas (unidades, los 4 canales, sin canceladas) de los últimos 7 y 30 días de
// cada grupo estrella y del total. Un SKU que cae en más de un grupo suma una
// sola vez en el total. La ventana cuenta "hoy" (hora Argentina) como día 1.
async function getVentasEstrella() {
  const { data: cfg, error: errCfg } = await supabase.from("repo_settings")
    .select("valor").eq("clave", CLAVE_GRUPOS_ESTRELLA).maybeSingle();
  if (errCfg) throw errCfg;
  const grupos: { prefijo: string; nombre: string }[] = Array.isArray(cfg?.valor) ? cfg.valor : [];

  const hoyAR = new Date(Date.now() - 3 * 3600 * 1000);
  const diaISO = (atras: number) => new Date(hoyAR.getTime() - atras * 86400000).toISOString().slice(0, 10);
  const desde7 = diaISO(6);
  const desde30 = diaISO(29);

  const porGrupo = new Map<string, { u7: number; u30: number }>(grupos.map((g) => [g.prefijo, { u7: 0, u30: 0 }]));
  const total = { u7: 0, u30: 0 };
  let datosHasta: string | null = null;

  // Un pedido por grupo (LIKE 'PREFIJO%'), paginado con orden fijo por id — sin
  // orden Postgres puede repetir/saltear filas entre páginas. Las filas se
  // juntan por id, así que una fila que matchea dos grupos no se duplica.
  const filas = new Map<number, { sku: string; cantidad: number; fecha: string }>();
  await Promise.all(grupos.map(async (g) => {
    let from = 0;
    while (true) {
      const { data, error } = await supabase.from("repo_ventas_items")
        .select("id, sku, cantidad, fecha")
        .eq("estado", "activa")
        .gte("fecha", desde30)
        .like("sku", `${g.prefijo}%`)
        .order("id", { ascending: true })
        .range(from, from + 999);
      if (error) throw error;
      for (const r of data ?? []) filas.set(r.id as number, r as { sku: string; cantidad: number; fecha: string });
      if (!data || data.length < 1000) break;
      from += 1000;
    }
  }));

  for (const r of filas.values()) {
    const sku = String(r.sku).toUpperCase();
    const q = Number(r.cantidad) || 0;
    const en7 = r.fecha >= desde7;
    let enAlguno = false;
    for (const g of grupos) {
      // LIKE trata "_" y "%" como comodines: acá se confirma el prefijo exacto.
      if (!sku.startsWith(g.prefijo)) continue;
      enAlguno = true;
      const acc = porGrupo.get(g.prefijo)!;
      acc.u30 += q;
      if (en7) acc.u7 += q;
    }
    if (!enAlguno) continue;
    total.u30 += q;
    if (en7) total.u7 += q;
    if (!datosHasta || r.fecha > datosHasta) datosHasta = r.fecha;
  }

  return json({
    desde7, desde30, hasta: diaISO(0), datos_hasta: datosHasta,
    total,
    grupos: grupos.map((g) => ({ prefijo: g.prefijo, nombre: g.nombre, ...porGrupo.get(g.prefijo)! })),
  });
}

// ─── Qué hacer hoy (ver hoy.ts) ─────────────────────────────────────────────

async function getHoy() {
  const hoy = hoyArgentina();
  const [plazos, pospuestos, respuestas, links, ventas] = await Promise.all([
    selectAll("repo_proveedor_entrega", (q) => q.order("proveedor", { ascending: true })),
    selectAll("repo_hoy_pospuesto", (q) => q.gte("hasta", hoy).order("clave", { ascending: true })),
    selectAll("prov_respuestas", (q) =>
      q.select("proveedor,sku,unidad,cantidad,fecha_entrega,no_entrega,creado_at").order("id", { ascending: true })),
    supabase.from("prov_links").select("proveedor,ultimo_acceso_at").is("baja_at", null),
    supabase.rpc("repo_hoy_ventas", { p_hoy: hoy }),
  ]);
  if (links.error) throw links.error;
  if (ventas.error) throw ventas.error;
  return json({
    hoy,
    plazos,
    pospuestos,
    respuestas: ultimas(respuestas as unknown as Respuesta[]),
    links: links.data ?? [],
    ventas: ventas.data ?? [],
  });
}

async function postPlazo(req: Request) {
  const { proveedor, dias, por } = await req.json();
  const nombre = String(proveedor ?? "").trim();
  const n = diasValidos(dias);
  if (!nombre || nombre.length > 80 || n === null) return json({ error: "La demora tiene que ser de 1 a 180 días" }, 400);
  const { error } = await supabase.from("repo_proveedor_entrega")
    .upsert({ proveedor: nombre, dias: n, updated_at: new Date().toISOString(), updated_by: por ?? null }, { onConflict: "proveedor" });
  if (error) throw error;
  return json({ ok: true });
}

// dias = 0 devuelve la tarea a la lista.
async function postPosponer(req: Request) {
  const { claves, dias, por } = await req.json();
  const lista = Array.isArray(claves) ? claves.map(claveValida) : [];
  if (!lista.length || lista.length > 500 || lista.includes(null)) return json({ error: "Faltan las tareas" }, 400);
  if (Number(dias) === 0) {
    const { error } = await supabase.from("repo_hoy_pospuesto").delete().in("clave", lista as string[]);
    if (error) throw error;
    return json({ ok: true });
  }
  const hasta = hastaFecha(hoyArgentina(), dias);
  if (!hasta) return json({ error: "Se puede posponer de 1 a 90 días" }, 400);
  const { error } = await supabase.from("repo_hoy_pospuesto")
    .upsert(lista.map((clave) => ({ clave, hasta, creado_por: por ?? null })), { onConflict: "clave" });
  if (error) throw error;
  return json({ ok: true, hasta });
}

// ─── Router ─────────────────────────────────────────────────────────────────

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS_HEADERS });

  const url = new URL(req.url);
  // El path real (sin el prefijo /reposicion-api que agrega Supabase)
  const path = url.pathname.replace(/^\/reposicion-api/, "") || "/";

  // Disparo programado desde la base cada 10 minutos: no hay usuario, autoriza el token guardado en Vault.
  if (req.method === "POST" && path === "/stock/cron") {
    const { data: valido, error } = await supabase.rpc("rev_sync_token_valido", { p: url.searchParams.get("t") ?? "" });
    if (error || valido !== true) return json({ error: "Sin acceso" }, 401);
    try {
      return json(await actualizarStockDeposito());
    } catch (err) {
      console.error(err);
      return json({ error: String(err) }, 500);
    }
  }

  if (!(await autorizado(req, consultas, APP_PASSWORD))) return json({ error: "Sin acceso" }, 401);
  const parts = path.split("/").filter(Boolean);

  try {
    if (req.method === "GET" && path === "/productos") return await getProductos(url);
    if (req.method === "POST" && path === "/stock/actualizar") return json(await actualizarStockDeposito());
    if (req.method === "GET" && path === "/proveedores") return await getProveedores();
    if (req.method === "GET" && path === "/pedidos") return await getPedidos();
    if (req.method === "GET" && path === "/quiebres") return await getQuiebres(url);
    if (req.method === "GET" && path === "/stock-historial") return await getStockHistorial(url);
    if (req.method === "GET" && path === "/grupos-estrella") return await getGruposEstrella();
    if (req.method === "POST" && path === "/grupos-estrella") return await putGruposEstrella(req);
    if (req.method === "GET" && path === "/ventas-estrella") return await getVentasEstrella();

    if (req.method === "POST" && parts[0] === "productos" && parts[2] === "proveedor") {
      return await postProveedor(decodeURIComponent(parts[1]), req);
    }
    if (req.method === "POST" && parts[0] === "productos" && parts[2] === "categoria") {
      return await postCategoria(decodeURIComponent(parts[1]), req);
    }
    if (req.method === "POST" && parts[0] === "productos" && parts[2] === "descontinuar") {
      return await postDescontinuar(decodeURIComponent(parts[1]), req);
    }
    if (req.method === "POST" && parts[0] === "productos" && parts[2] === "temporada") {
      return await postTemporada(decodeURIComponent(parts[1]), req);
    }
    if (req.method === "GET" && path === "/hoy") return await getHoy();
    if (req.method === "POST" && path === "/hoy/plazo") return await postPlazo(req);
    if (req.method === "POST" && path === "/hoy/posponer") return await postPosponer(req);
    if (req.method === "POST" && path === "/pedidos") return await postPedido(req);
    if (req.method === "POST" && parts[0] === "pedidos" && parts[2] === "titulo") {
      return await postTituloPedido(decodeURIComponent(parts[1]), req);
    }
    if (req.method === "POST" && parts[0] === "pedidos" && parts[2] === "cancelar") {
      return await postCancelarPedido(decodeURIComponent(parts[1]), req);
    }
    if (req.method === "POST" && parts[0] === "pedidos" && parts[2] === "recibir") {
      return await postRecibirItems(decodeURIComponent(parts[1]), req);
    }
    if (req.method === "POST" && parts[0] === "pedidos" && parts[2] === "proveedor") {
      return await postCambiarProveedor(decodeURIComponent(parts[1]), req);
    }
    if (req.method === "POST" && parts[0] === "pedidos" && parts[2] === "todo-deposito") {
      return await postTodoDeposito(decodeURIComponent(parts[1]));
    }
    if (req.method === "PATCH" && parts[0] === "pedidos" && parts[2] === "items") {
      return await patchPedidoItems(decodeURIComponent(parts[1]), req);
    }

    return json({ error: "Ruta no encontrada" }, 404);
  } catch (err) {
    console.error(err);
    return json({ error: String(err) }, 500);
  }
});
