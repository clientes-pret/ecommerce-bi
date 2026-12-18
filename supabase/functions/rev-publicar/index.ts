// supabase/functions/rev-publicar/index.ts
//
// "Publicar en mi cuenta" del portal de revendedores. Rutas que llama el navegador con la sesión del revendedor:
//   POST /preparar  {sku}     → la publicación de Pret de ese producto con todos sus colores (stock, costo mayorista,
//                               mínimo, catálogo, si ya lo publicó).
//   POST /publicar  {...}     → publica UN producto en el momento (tradicional y/o catálogo, Clásica/Premium, marca).
//   POST /encolar   {skus, …} → publicación masiva: deja los productos elegidos en la cola (rev_publicar_cola).
//   POST /lotes               → avance de sus publicaciones masivas.
//   POST /cancelar  {lote}    → cancela lo que todavía no se publicó de un lote.
//   POST /cotizar   {skus, …} → precio sugerido con la comisión, el cargo fijo y el envío reales (ver precios.ts).
//   POST /precios/lista | probar | margen | aplicar → «Precios bajos» y «Márgenes» (revendedor: lo suyo; admin: todo).
// Y el proceso por detrás: la base lo dispara cada minuto con ?t=<token> (pg_cron → disparar_rev_funcion) y publica lo
// pendiente de la cola. Todo lo que manda el navegador se vuelve a controlar acá (ver nucleo.ts y logic.ts).

import { tieneSistema } from "../_shared/acceso.ts";
import { COLUMNAS_REVENDEDOR, type Revendedor, tokenValido } from "../_shared/rev_ml.ts";
import { esMarcaPropia, GANANCIA_NETA_POR_DEFECTO, leerMedidas, leerOpcionesMasivas, leerPedido, MAX_PRODUCTOS_POR_LOTE, TIPOS_VENTA, type TipoVenta } from "./logic.ts";
import {
  coloresDe, comisionMLEstimada, cuentaPuedePublicar, datosSkus, detalleCatalogo, ErrorUsuario, type Json, leerItemPret, LimiteML, marcasPropias, procesarCola,
  publicacionesPret, publicarProducto, recargoCuotasEstimado, supabase, tokenPret, medidasGuardadas,
} from "./nucleo.ts";
import { analizarPendientes, aplicarCambios, cargosML, envioConEstimado, impuestosPct, listaPrecios, precioPorMargen, probarPrecio } from "./precios_ml.ts";
import { cotizarColores, dimensiones, leerCambios, puedeVerMargenes, sinPrecioDePret, vistaPermitida } from "./precios.ts";
import { marcaDe } from "./logic.ts";
import { etiquetas, listarVentas, type Quien } from "./ventas.ts";
import { leerConfig, puedeVerPromos, REV_PROMOS_PRUEBA } from "./promos.ts";
import { guardarConfig, listaPromos, moverManual, revisarPromos } from "./promos_ml.ts";
import { entregas, marcarEntrega } from "./entregas.ts";
import { codigoBarrasValido } from "./gtin.ts";
import { guardarDescripcion, guardarFotoFinal, verConfiguracion } from "./configuracion_db.ts";
import {
  cambiarColchon, cambiarCondiciones, cambiarDescuento, cambiarEstado, cambiarMixto, cambiarSincroniza, descontarVenta, guardarAcceso, guardarFicha, guardarLogo, crearInvitacion, rechazarPendiente, publicaciones as publicacionesAdmin, resumen as resumenAdmin,
} from "./admin.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const fallo = (error: string, status = 400) => json({ error }, status);

async function revendedorDe(req: Request): Promise<{ rev: Revendedor; jwt: string } | Response> {
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return fallo("Tenés que entrar al portal.", 401);
  const { data: u, error } = await supabase.auth.getUser(jwt);
  if (error || !u?.user) return fallo("Tu sesión venció: volvé a entrar.", 401);
  const { data: vin } = await supabase.from("rev_usuarios").select("revendedor_id").eq("user_id", u.user.id).maybeSingle();
  if (!vin) return fallo("Tu usuario no es de un revendedor.", 403);
  const { data: rev } = await supabase.from("rev_revendedores").select(COLUMNAS_REVENDEDOR).eq("id", vin.revendedor_id).maybeSingle();
  if (!rev) return fallo("No encontré tu cuenta.", 403);
  if ((rev as Revendedor).estado === "inactivo") return fallo("Tu cuenta está desactivada: hablá con Pret a Home.", 403);
  // También pueden las cuentas propias de "solo publicar", aunque estén 'pausadas' (19/11/2026).
  if ((rev as Revendedor).estado === "pendiente") return fallo("Tu cuenta está esperando la aprobación de Pret a Home.", 403);
  if (!(await cuentaPuedePublicar(rev as Revendedor))) return fallo("Tu cuenta de Mercado Libre no está conectada: pedile a Pret a Home el link para reconectarla.", 409);
  return { rev: rev as Revendedor, jwt };
}

/** Para Ventas: un revendedor (aunque su cuenta esté desconectada, para que vea lo registrado) o el admin/dueño del panel. */
async function quienLlama(req: Request, permitirSoloVentas = false): Promise<Quien | Response> {
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return fallo("Tenés que entrar al portal.", 401);
  const { data: u, error } = await supabase.auth.getUser(jwt);
  if (error || !u?.user) return fallo("Tu sesión venció: volvé a entrar.", 401);
  const { data: vin } = await supabase.from("rev_usuarios").select("revendedor_id").eq("user_id", u.user.id).maybeSingle();
  if (vin) {
    const { data: rev } = await supabase.from("rev_revendedores").select(COLUMNAS_REVENDEDOR).eq("id", vin.revendedor_id).maybeSingle();
    if (!rev) return fallo("No encontré tu cuenta.", 403);
    return { rev: rev as Revendedor, admin: false };
  }
  const { data: perfil } = await supabase.from("cc_perfiles").select("rol,sistemas").eq("id", u.user.id).maybeSingle();
  if (tieneSistema(perfil, "revendedores")) return { rev: null, admin: true };
  // «Revendedores: solo ventas» (16/12/2026): como el admin, pero solo donde se pide permitirSoloVentas (/ventas, /etiquetas y Entregas del día).
  if (tieneSistema(perfil, "revendedores_ventas")) {
    return permitirSoloVentas ? { rev: null, admin: true, soloVentas: true } : fallo("Tu usuario solo puede ver las ventas.", 403);
  }
  return fallo("Tu usuario no tiene acceso.", 403);
}

// ───────────────────────── /preparar ─────────────────────────
async function preparar(rev: Revendedor, jwt: string, b: Json): Promise<Response> {
  const sku = String(b.sku ?? "").trim();
  if (!sku) return fallo("Falta el producto.");
  const filas = await publicacionesPret([sku]);
  const tra = filas.find((f) => f.tipo === "tradicional");
  const tok = await tokenPret();
  let item = null;
  let colores: { sku: string; color: string | null; variacion: { price?: number; picture_ids?: string[] } | null }[] = [{ sku, color: null, variacion: null }];
  if (tra) {
    item = await leerItemPret(tok, tra.ml_item_id);
    colores = coloresDe(item);
    if (!colores.some((c) => c.sku === sku)) colores.unshift({ sku, color: null, variacion: null });
  }
  const skus = colores.map((c) => c.sku);
  const [todas, det, propias, ya, comision] = await Promise.all([
    publicacionesPret(skus), detalleCatalogo(jwt, skus), marcasPropias(),
    supabase.from("rev_publicaciones").select("sku").eq("revendedor_id", rev.id).in("sku", skus),
    comisionMLEstimada(),
  ]);
  const yaPor = new Map<string, number>();
  for (const r of (ya.data ?? []) as { sku: string }[]) yaPor.set(r.sku, (yaPor.get(r.sku) ?? 0) + 1);
  const pics = new Map((item?.pictures ?? []).map((p) => [p.id, p.secure_url || p.url || ""]));
  const marca = item ? marcaDe(item) : null;
  return json({
    item: item ? { id: item.id, titulo: item.title, permalink: tra?.permalink, marca, modelo: item.attributes?.find((a) => a.id === "MODEL")?.value_name ?? null, marca_propia: esMarcaPropia(marca, propias) } : null,
    seleccionado: sku,
    tipos_venta: TIPOS_VENTA,
    comision_ml: comision,
    ganancia_defecto: GANANCIA_NETA_POR_DEFECTO,
    recargo_cuotas: await recargoCuotasEstimado(),
    colores: colores.map((c) => {
      const d = det.get(c.sku);
      const cat = todas.find((f) => f.sku === c.sku && f.tipo === "catalogo" && f.catalog_product_id);
      return {
        sku: c.sku, color: c.color,
        foto: c.variacion?.picture_ids?.map((i) => pics.get(i)).find(Boolean) ?? null,
        precio_pret: c.variacion?.price ?? item?.price ?? cat?.precio ?? null,
        en_catalogo: !!d,
        ofrecido: d ? Number(d.stock_ofrecido ?? 0) : 0,
        costo_mayorista: d?.precio_mayorista ?? null,
        precio_minimo: d?.precio_minimo ?? null,
        // Marca Pret: sin opción de sumarse al catálogo (decisión del usuario, 11/12/2026).
        catalogo: cat && !esMarcaPropia(cat.marca, propias) ? { catalog_product_id: cat.catalog_product_id, ml_item_id: cat.ml_item_id } : null,
        ya_publicadas: yaPor.get(c.sku) ?? 0,
      };
    }),
  });
}

// ───────────────────────── /cotizar (precio sugerido con los cargos reales) ─────────────────────────
async function cotizar(rev: Revendedor, b: Json): Promise<Response> {
  const skus = Array.isArray(b.skus) ? [...new Set(b.skus.map((s) => String(s).trim()).filter(Boolean))].slice(0, 40) : [];
  const tipos = Array.isArray(b.tipos_venta) ? b.tipos_venta.map(String).filter((t): t is TipoVenta => t in TIPOS_VENTA) : [];
  const ganancia = Number(b.ganancia ?? GANANCIA_NETA_POR_DEFECTO);
  if (!skus.length || !tipos.length) return fallo("Elegí al menos un color y Clásica o Premium.");
  if (!Number.isFinite(ganancia) || ganancia < 0 || ganancia > 50) return fallo("La ganancia tiene que estar entre 0 y 50 %.");
  const d = await datosSkus(skus, true, rev.id);
  const costo = Math.max(0, ...skus.map((s) => d.costo(s) ?? 0));
  const imp = await impuestosPct();
  if (!costo) return json({ costo: null, impuestos_pct: imp, tipos: {} });
  const tokRev = await tokenValido(supabase, rev);
  if (!tokRev) return fallo("Tu cuenta de Mercado Libre se desconectó: pedile a Pret a Home el link para reconectarla.", 409);
  // Categoría y medidas del paquete: las de la publicación de Pret que se va a copiar (o la de catálogo).
  const filas = await publicacionesPret(skus);
  const itemId = String(b.item_id ?? "") || filas.find((f) => f.tipo === "tradicional")?.ml_item_id || filas.find((f) => f.tipo === "catalogo")?.ml_item_id;
  if (!itemId || !filas.some((f) => f.ml_item_id === itemId)) return fallo("No encontré la publicación de Pret a Home de ese producto.");
  const item = await leerItemPret(await tokenPret(), itemId);
  // Cada color con su costo y las medidas de su paquete.
  const dimsItem = dimensiones(item.attributes);
  const colores = await Promise.all(skus.map(async (sku) => ({ sku, costo: d.costo(sku) ?? 0, dims: dimsItem ?? dimensiones(await medidasGuardadas(sku)) })));
  const masCaro = colores.reduce((a, c) => (c.costo > a.costo ? c : a));
  const manualSku = b.precios_sku as Record<string, Record<string, unknown> | undefined> | undefined;
  const out: Record<string, unknown> = {};
  for (const t of tipos) {
    const unico = Number((b.precios as Record<string, unknown> | undefined)?.[t]);
    const q = await cotizarColores(colores, ganancia, imp, (s) => Number(manualSku?.[s]?.[t]) || unico || 0,
      (dims, precio) => envioConEstimado(tokRev, rev.ml_user_id, { dims, precio, tipo: t }), cargosML(tokRev, item.category_id, t));
    // Lo de arriba (el color más caro) es lo que lee una pantalla vieja todavía abierta.
    out[t] = { ...q[masCaro.sku], colores: q };
  }
  return json({ costo, impuestos_pct: imp, tipos: out });
}

// ───────────────────────── /publicar (un producto, en el momento) ─────────────────────────
async function publicarUno(rev: Revendedor, b: Json): Promise<Response> {
  const lp = leerPedido(b);
  if (!lp.ok) return fallo(lp.error);
  const p = lp.pedido;
  const d = await datosSkus(p.skus, false, rev.id);
  for (const s of p.skus) {
    if (!d.habilitado(s)) return fallo(`${s} no está en el catálogo para revendedores.`);
    if (d.stock(s) < 1) return fallo(`${s} no tiene stock para ofrecer ahora.`);
    const min = d.minimo(s);
    const suyos = p.preciosSku ? Object.values(p.preciosSku[s]) : [p.precio, ...Object.values(p.preciosTipo ?? {})];
    if (min != null && Math.min(...suyos) < min) return fallo(`El precio mínimo de ${s} es $ ${min.toLocaleString("es-AR")}: no se puede publicar más barato.`);
  }
  const itemId = p.tradicional ? String(b.item_id ?? "") : null;
  const tokPret = await tokenPret();
  if (p.tradicional) {
    const filas = await publicacionesPret(p.skus);
    const deItem = new Set(filas.filter((f) => f.tipo === "tradicional" && f.ml_item_id === itemId).map((f) => f.sku));
    if (!itemId || p.skus.some((s) => !deItem.has(s))) return fallo("Los colores elegidos no son de esa publicación de Pret a Home. Volvé a abrir el producto.");
    if (p.marca) {
      const item = await leerItemPret(tokPret, itemId);
      if (!esMarcaPropia(marcaDe(item), await marcasPropias())) return fallo(`Este producto es de la marca ${marcaDe(item) ?? "de un proveedor"}: solo se puede publicar con su marca original.`);
    }
  }
  const tokRev = await tokenValido(supabase, rev);
  if (!tokRev) return fallo("Tu cuenta de Mercado Libre se desconectó: pedile a Pret a Home el link para reconectarla.", 409);
  const resultados = await publicarProducto(rev, tokRev, tokPret, {
    itemId, skus: p.skus, precios: new Map(p.skus.map((s) => [s, p.precio])), cantidades: new Map(p.skus.map((s) => [s, d.stock(s)])),
    tradicional: p.tradicional, catalogo: p.catalogo, marca: p.marca, titulo: p.titulo, modelo: p.modelo, tiposVenta: p.tiposVenta, pausada: p.pausada,
    recargoCuotas: p.recargoCuotas, comision: await comisionMLEstimada(), preciosTipo: p.preciosTipo, preciosSku: p.preciosSku,
  });
  console.log(`rev-publicar ${rev.nickname ?? rev.id}: ${resultados.filter((r) => r.ok).length} creadas, ${resultados.filter((r) => !r.ok).length} con error`);
  return json({ resultados });
}

// ───────────────────────── publicación masiva ─────────────────────────
async function encolar(rev: Revendedor, b: Json): Promise<Response> {
  const lo = leerOpcionesMasivas(b);
  if (!lo.ok) return fallo(lo.error);
  const op = lo.op;
  const elegidos = Array.isArray(b.skus) ? [...new Set(b.skus.map((s) => String(s).trim()).filter(Boolean))] : [];
  if (!elegidos.length) return fallo("Elegí al menos un producto.");
  if (elegidos.length > MAX_PRODUCTOS_POR_LOTE) return fallo(`Son ${elegidos.length} productos; el máximo por vez es ${MAX_PRODUCTOS_POR_LOTE}.`);

  // Se agrupan los colores por publicación de Pret (la más vendida de cada SKU), así cada producto se publica junto.
  const [filas, propias] = await Promise.all([publicacionesPret(elegidos), marcasPropias()]);
  const grupos = new Map<string, { item_id: string | null; skus: string[] }>();
  const sinPublicacion: string[] = [];
  for (const s of elegidos) {
    const tra = filas.find((f) => f.sku === s && f.tipo === "tradicional");
    const cat = filas.find((f) => f.sku === s && f.tipo === "catalogo" && f.catalog_product_id && !esMarcaPropia(f.marca, propias));
    if (op.tradicional && tra) {
      const k = "t:" + tra.ml_item_id;
      if (!grupos.has(k)) grupos.set(k, { item_id: tra.ml_item_id, skus: [] });
      grupos.get(k)!.skus.push(s);
    } else if (op.catalogo && cat) {
      grupos.set("c:" + s, { item_id: null, skus: [s] });
    } else sinPublicacion.push(s);
  }
  if (!grupos.size) return fallo("Ninguno de los productos elegidos tiene una publicación de Pret a Home del tipo que elegiste.");
  const lote = crypto.randomUUID();
  const opciones = { tradicional: op.tradicional, catalogo: op.catalogo, marca: op.marca, tipos_venta: op.tiposVenta, pausada: op.pausada, regla: op.regla, recargo_cuotas: op.recargoCuotas, bajar_33: op.bajar33 === true };
  const { error } = await supabase.from("rev_publicar_cola").insert([...grupos.values()].map((g) => ({
    revendedor_id: rev.id, lote, item_id: g.item_id, skus: g.skus, todos_colores: op.todosColores && !!g.item_id, opciones,
  })));
  if (error) throw new Error(error.message);
  return json({ lote, productos: grupos.size, sin_publicacion: sinPublicacion });
}

async function lotes(rev: Revendedor): Promise<Response> {
  const desde = new Date(Date.now() - 7 * 86400_000).toISOString();
  const { data, error } = await supabase.from("rev_publicar_cola")
    .select("id,lote,item_id,skus,estado,resultados,error,creado_at,terminado_at,opciones")
    .eq("revendedor_id", rev.id).gte("creado_at", desde).order("id", { ascending: false }).limit(1000);
  if (error) throw new Error(error.message);
  return json({ filas: data ?? [], comision_ml: await comisionMLEstimada(), ganancia_defecto: GANANCIA_NETA_POR_DEFECTO, recargo_cuotas: await recargoCuotasEstimado() });
}

// ───────────────────────── medidas del paquete ─────────────────────────
// Cuando ML pide las medidas del paquete y la publicación de Pret no las tiene, el revendedor las carga una vez por
// producto (sirven para todos los revendedores) y se vuelve a publicar lo que había fallado por eso.
async function guardarMedidas(rev: Revendedor, b: Json): Promise<Response> {
  const sku = String(b.sku ?? "").trim();
  if (!sku) return fallo("Falta el producto.");
  const lm = leerMedidas(b);
  if (!lm.ok) return fallo(lm.error);
  const { data: cat } = await supabase.from("rev_catalogo").select("sku").eq("sku", sku).eq("habilitado", true).maybeSingle();
  if (!cat) return fallo(`${sku} no está en el catálogo para revendedores.`);
  const { error } = await supabase.from("rev_medidas_paquete").upsert({
    sku, alto_cm: lm.m.alto, ancho_cm: lm.m.ancho, largo_cm: lm.m.largo, peso_g: lm.m.peso, revendedor_id: rev.id,
    actualizado_at: new Date().toISOString(),
  }, { onConflict: "sku" });
  if (error) throw new Error(error.message);
  return json({ ok: true, medidas: lm.m });
}

// ───────────────────────── código de barras ─────────────────────────
// Cuando ML exige el código y no aceptó el generado (o el que se había cargado), el revendedor lo carga para ese producto.
// Es suyo: se guarda solo para él y se usa al volver a publicar (nucleo.ts, codigoGenerado).
async function guardarGtin(rev: Revendedor, b: Json): Promise<Response> {
  const sku = String(b.sku ?? "").trim();
  const gtin = String(b.gtin ?? "").replace(/\s+/g, "");
  if (!sku) return fallo("Falta el producto.");
  if (!codigoBarrasValido(gtin)) return fallo("Ese código no es válido: tiene que tener 8, 12, 13 o 14 números, tal como figura debajo de las barras.");
  const { data: cat } = await supabase.from("rev_catalogo").select("sku").eq("sku", sku).eq("habilitado", true).maybeSingle();
  if (!cat) return fallo(`${sku} no está en el catálogo para revendedores.`);
  const { error } = await supabase.from("rev_gtin_generado").upsert({
    revendedor_id: rev.id, sku, gtin, origen: "revendedor", creado_at: new Date().toISOString(),
  }, { onConflict: "revendedor_id,sku" });
  if (error) return /duplicate|unique/i.test(error.message) ? fallo("Ya usaste ese código en otro producto.") : (() => { throw new Error(error.message); })();
  return json({ ok: true, gtin });
}

/** Vuelve a poner en la cola un producto de una publicación masiva que falló por las medidas o el código de barras (lo ya publicado no se repite). */
async function reintentar(rev: Revendedor, b: Json): Promise<Response> {
  const id = Number(b.id);
  if (!Number.isInteger(id) || id <= 0) return fallo("Falta el producto.");
  const { data: f } = await supabase.from("rev_publicar_cola").select("id,estado,resultados").eq("id", id).eq("revendedor_id", rev.id).maybeSingle();
  if (!f) return fallo("No encontré ese producto.", 404);
  if (["pendiente", "procesando"].includes(String(f.estado))) return json({ ok: true, ya_en_cola: true });
  const res = (f.resultados ?? []) as Array<{ faltan_medidas?: boolean; falta_gtin?: boolean }>;
  if (!res.some((r) => r.faltan_medidas || r.falta_gtin)) return fallo("Ese producto no tiene nada pendiente por medidas o código de barras.");
  const { error } = await supabase.from("rev_publicar_cola").update({
    estado: "pendiente", error: null, intentos: 0, terminado_at: null, resultados: res.filter((r) => !r.faltan_medidas && !r.falta_gtin),
  }).eq("id", id).eq("revendedor_id", rev.id);
  if (error) throw new Error(error.message);
  return json({ ok: true });
}

async function cancelar(rev: Revendedor, b: Json): Promise<Response> {
  const lote = String(b.lote ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(lote)) return fallo("Falta el lote.");
  const { data, error } = await supabase.from("rev_publicar_cola").update({ estado: "cancelado", terminado_at: new Date().toISOString() })
    .eq("revendedor_id", rev.id).eq("lote", lote).eq("estado", "pendiente").select("id");
  if (error) throw new Error(error.message);
  return json({ cancelados: data?.length ?? 0 });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return fallo("Método no permitido.", 405);
  const url = new URL(req.url);
  const ruta = url.pathname.replace(/\/+$/, "");
  try {
    // Proceso por detrás (cola): lo dispara la base con el token de Vault.
    if (url.searchParams.has("t")) {
      const { data: ok, error } = await supabase.rpc("rev_sync_token_valido", { p: url.searchParams.get("t") ?? "" });
      if (error || ok !== true) return new Response("No autorizado", { status: 401 });
      const inicio = Date.now();
      const cola = await procesarCola();
      // Con el tiempo que sobra se actualiza el panel «Precios bajos». Si falla, la cola de publicación no se entera.
      let precios: unknown;
      try { precios = await analizarPendientes(Math.min(35_000, 115_000 - (Date.now() - inicio))); }
      catch (e) { console.error("precios:", (e as Error).message); precios = { error: (e as Error).message }; }
      // «Promociones»: revisión cada 6 h y automático, con lo que quede de tiempo. Si falla, lo demás no se entera.
      let promos: unknown;
      try { promos = await revisarPromos(Math.min(30_000, 120_000 - (Date.now() - inicio))); }
      catch (e) { console.error("promos:", (e as Error).message); promos = { error: (e as Error).message }; }
      return json({ ...cola, precios, promos });
    }
    let body: Json = {};
    // Portal de administrador: solo admin/dueño del panel.
    if (ruta.includes("/admin/")) {
      // «Entregas del día» también es de Ventas: la ve (y marca) el acceso «solo ventas».
      const q = await quienLlama(req, ruta.endsWith("/admin/entregas") || ruta.endsWith("/admin/entregas/marcar"));
      if (q instanceof Response) return q;
      if (!q.admin) return fallo("Solo para el administrador.", 403);
      if (ruta.endsWith("/admin/resumen")) return json(await resumenAdmin());
      if (ruta.endsWith("/admin/publicaciones")) return json(await publicacionesAdmin());
      let b: Json = {};
      try { b = await req.json(); } catch { /* vacío */ }
      try {
        if (ruta.endsWith("/admin/revendedor/estado")) return json(await cambiarEstado(b));
        if (ruta.endsWith("/admin/revendedor/descuento")) return json(await cambiarDescuento(b));
        if (ruta.endsWith("/admin/revendedor/stock")) return json(await cambiarSincroniza(b));
        if (ruta.endsWith("/admin/revendedor/mixto")) return json(await cambiarMixto(b));
        if (ruta.endsWith("/admin/entregas")) return json(await entregas(b));
        if (ruta.endsWith("/admin/entregas/marcar")) {
          const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
          return json(await marcarEntrega(b, (await supabase.auth.getUser(jwt)).data?.user?.email ?? "administrador"));
        }
        if (ruta.endsWith("/admin/revendedor/condiciones")) return json(await cambiarCondiciones(b));
        if (ruta.endsWith("/admin/revendedor/ficha")) return json(await guardarFicha(b));
        if (ruta.endsWith("/admin/revendedor/logo")) return json(await guardarLogo(b));
        if (ruta.endsWith("/admin/descontar")) return json(await descontarVenta(b));
        if (ruta.endsWith("/admin/invitar")) return json(await crearInvitacion(b, "administrador"));
        if (ruta.endsWith("/admin/revendedor/rechazar")) return json(await rechazarPendiente(b));
        if (ruta.endsWith("/admin/config/colchon")) return json(await cambiarColchon(b));
        if (ruta.endsWith("/admin/revendedor/acceso")) return json(await guardarAcceso(b));
      } catch (e) { return fallo((e as Error).message, 400); }
      return fallo("No encontrado.", 404);
    }
    // Configuración de publicaciones nuevas (fotos finales y descripción de la empresa): cada revendedor la suya; el administrador, la de cualquiera.
    if (ruta.includes("/configuracion/")) {
      const q = await quienLlama(req);
      if (q instanceof Response) return q;
      try { body = await req.json(); } catch { /* vacío */ }
      const revId = q.admin ? Number(body.revendedor_id) : (q.rev as Revendedor).id;
      if (!Number.isInteger(revId) || revId <= 0) return fallo("Falta elegir el revendedor.");
      const por = q.admin ? "administrador" : `revendedor ${revId}`;
      try {
        if (ruta.endsWith("/configuracion/leer")) return json(await verConfiguracion(revId));
        if (ruta.endsWith("/configuracion/descripcion")) return json(await guardarDescripcion(revId, body.descripcion, por));
        if (ruta.endsWith("/configuracion/foto")) return json(await guardarFotoFinal(revId, body, por));
      } catch (e) { return fallo((e as Error).message); }
      return fallo("No encontrado.", 404);
    }
    // Sección «Promociones» (en prueba: Florinda y el administrador). El admin elige de qué revendedor.
    if (ruta.includes("/promos/")) {
      const q = await quienLlama(req);
      if (q instanceof Response) return q;
      try { body = await req.json(); } catch { /* vacío */ }
      const mia = q.rev as Revendedor | null;
      if (!puedeVerPromos(q.admin, mia?.id)) return fallo("Esa sección todavía no está habilitada para tu cuenta.", 403);
      if (!q.admin && (mia!.estado === "inactivo" || !(await cuentaPuedePublicar(mia!)))) return fallo("Tu cuenta de Mercado Libre no está conectada o está desactivada: hablá con Pret a Home.", 409);
      const revId = q.admin ? Number(body.revendedor_id) || REV_PROMOS_PRUEBA[0] : mia!.id;
      if (!(revId > 0)) return fallo("Falta el revendedor.");
      const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
      const por = `${q.admin ? "administrador" : "revendedor"} ${(await supabase.auth.getUser(jwt)).data?.user?.email ?? ""}`.trim();
      if (ruta.endsWith("/promos/lista")) return json(await listaPromos(revId));
      if (ruta.endsWith("/promos/config")) {
        const lc = leerConfig(body);
        if (!lc.ok) return fallo(lc.error);
        return json(await guardarConfig(revId, lc.cfg, por));
      }
      if (ruta.endsWith("/promos/entrar") || ruta.endsWith("/promos/salir")) {
        const item = String(body.ml_item_id ?? ""), clave = String(body.clave ?? "");
        if (!/^MLA\d+$/.test(item) || !clave) return fallo("Falta la publicación o la promoción.");
        const stock = body.stock == null || body.stock === "" ? null : Math.round(Number(body.stock));
        if (stock != null && !(stock > 0)) return fallo("Stock inválido.");
        return json(await moverManual(revId, item, clave, ruta.endsWith("/entrar") ? "entrar" : "salir", por, stock));
      }
      return fallo("No encontrado.", 404);
    }
    // Panel «Precios bajos»: cada revendedor ve y corrige lo suyo; el admin/dueño del panel, lo de todos.
    if (ruta.includes("/precios/")) {
      const q = await quienLlama(req);
      if (q instanceof Response) return q;
      try { body = await req.json(); } catch { /* vacío */ }
      const mia = q.rev as Revendedor | null;
      if (!q.admin && (mia!.estado === "inactivo" || !(await cuentaPuedePublicar(mia!)))) return fallo("Tu cuenta de Mercado Libre no está conectada o está desactivada: hablá con Pret a Home.", 409);
      if (ruta.endsWith("/precios/lista")) {
        const vista = vistaPermitida(q.admin, body.vista);
        if (!vista) return fallo("Esa sección es solo para el administrador.", 403);
        if (vista === "margen" && !puedeVerMargenes(q.admin, mia?.id)) return fallo("Esa sección todavía no está habilitada para tu cuenta.", 403);
        const r = await listaPrecios(vista, q.admin ? null : mia!.id);
        // El revendedor no ve ni la cantidad de la sección de Pret. «Márgenes» no muestra Pret a nadie.
        if (!q.admin) r.totales = { ...r.totales, bajo: 0 };
        if (!q.admin || vista === "margen") r.filas = r.filas.map(sinPrecioDePret);
        return json(r);
      }
      if (ruta.endsWith("/precios/probar")) {
        const revId = q.admin ? Number(body.revendedor_id) : mia!.id, precio = Number(body.precio);
        if (!(precio > 0)) return fallo("Precio inválido.");
        return json(await probarPrecio(revId, String(body.ml_item_id ?? ""), precio));
      }
      if (ruta.endsWith("/precios/margen")) {
        if (!puedeVerMargenes(q.admin, mia?.id)) return fallo("Esa sección todavía no está habilitada para tu cuenta.", 403);
        const revId = q.admin ? Number(body.revendedor_id) : mia!.id, margen = Number(body.margen);
        if (!(margen >= 0 && margen < 90)) return fallo("Margen inválido.");
        return json(await precioPorMargen(revId, String(body.ml_item_id ?? ""), margen));
      }
      if (ruta.endsWith("/precios/aplicar")) {
        const lc = leerCambios(body.cambios);
        if (!lc.ok) return fallo(lc.error);
        if (!q.admin && lc.cambios.some((c) => c.revendedor_id !== mia!.id)) return fallo("Solo podés cambiar precios de tus publicaciones.", 403);
        const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
        const email = (await supabase.auth.getUser(jwt)).data?.user?.email ?? "";
        return json(await aplicarCambios(lc.cambios, `${q.admin ? "administrador" : "revendedor"} ${email}`));
      }
      return fallo("No encontrado.", 404);
    }
    // Ventas y etiquetas: las ve el revendedor (las suyas) y el admin/dueño del panel (las de todos).
    if (ruta.endsWith("/ventas") || ruta.endsWith("/etiquetas")) {
      const q = await quienLlama(req, true);
      if (q instanceof Response) return q;
      try { body = await req.json(); } catch { /* vacío */ }
      if (ruta.endsWith("/ventas")) return json(await listarVentas(q, body));
      const r = await etiquetas(q, body);
      if (r instanceof Response) return new Response(r.body, { status: 200, headers: { ...CORS, "Content-Type": "application/pdf" } });
      return fallo(r.error, r.status ?? 400);
    }
    const quien = await revendedorDe(req);
    if (quien instanceof Response) return quien;
    try { body = await req.json(); } catch { /* vacío */ }
    if (ruta.endsWith("/preparar")) return await preparar(quien.rev, quien.jwt, body);
    if (ruta.endsWith("/cotizar")) return await cotizar(quien.rev, body);
    if (ruta.endsWith("/publicar")) return await publicarUno(quien.rev, body);
    if (ruta.endsWith("/encolar")) return await encolar(quien.rev, body);
    if (ruta.endsWith("/lotes")) return await lotes(quien.rev);
    if (ruta.endsWith("/cancelar")) return await cancelar(quien.rev, body);
    if (ruta.endsWith("/medidas")) return await guardarMedidas(quien.rev, body);
    if (ruta.endsWith("/gtin")) return await guardarGtin(quien.rev, body);
    if (ruta.endsWith("/reintentar")) return await reintentar(quien.rev, body);
    return fallo("No encontrado.", 404);
  } catch (e) {
    if (e instanceof LimiteML) return fallo("Mercado Libre pidió ir más despacio. Esperá unos minutos y probá de nuevo (o usá Publicar seleccionados, que va a su ritmo).", 429);
    console.error("rev-publicar:", (e as Error).message);
    return fallo(e instanceof ErrorUsuario ? e.message : (e as Error).message || "Error inesperado.", 500);
  }
});
