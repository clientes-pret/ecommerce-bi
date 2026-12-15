// Crea en Mercado Libre la publicación de una opción de cuotas que le falta a un producto. La red y la base entran por
// `Deps`, así se prueba sin tocar nada.
//
// Protecciones: antes de publicar se vuelve a leer el producto (activo, con stock y sin esa opción); la clave
// (producto, opción) se "toma" para que dos clics no publiquen dos veces; y después de crear se vuelve a leer: si no
// quedó como se pidió (otro producto → no compartiría stock, u otras cuotas → precio equivocado) se pausa y se frena.
// deno-lint-ignore-file no-explicit-any
import { EN_ML, NOMBRE, OPCIONES, opcionDe, precioNuevo } from "./cuotas-calc.js";

// `frenar`: el problema no es solo de este producto (ML lo rechazó o no se sabe qué pasó): una tanda se detiene.
export class Pedido extends Error {
  constructor(mensaje: string, public frenar = false) {
    super(mensaje);
  }
}

export type Respuesta = { status: number; body: any };
export type Deps = {
  ml: (metodo: string, path: string, cuerpo?: unknown) => Promise<Respuesta>;
  vendedor: () => Promise<string>;
  producto: (up: string) => Promise<any | null>;
  config: () => Promise<any>;
  guardarConfig: (campos: Record<string, unknown>) => Promise<any>;
  publicacion: (up: string, opcion: string) => Promise<any | null>;
  tomar: (fila: Record<string, unknown>) => Promise<boolean>; // false si ya existía
  cambiar: (up: string, opcion: string, campos: Record<string, unknown>) => Promise<any>;
  soltar: (up: string, opcion: string) => Promise<void>;
  esperar: (ms: number) => Promise<void>;
};
export type Quien = { nombre: string };

export function textoML(r: Respuesta): string {
  const b = r.body ?? {};
  const causas = (Array.isArray(b.cause) ? b.cause : []).map((c: any) => (typeof c === "string" ? c : c?.message || c?.code || c?.detail)).filter(Boolean);
  const texto = [b.message || b.error, ...causas].filter(Boolean).join(" · ");
  return `Mercado Libre respondió ${r.status}${texto ? `: ${texto}` : ""}`.slice(0, 900);
}

// Código de barras repetido (15/12/2026): el mismo GTIN cargado en productos distintos (ej. 8592127175102 en acolchados
// de varios tamaños y colores). ML lo dice «…que no hayas usado en la publicación de otra categoría/marca» aunque la
// categoría sea la misma. El código viene del producto y ML no deja mandar otro al crear, así que no se puede saltear
// desde acá: es de ese producto solo, la tanda sigue con los demás.
export const esGtinRepetido = (r: Respuesta) => /c[oó]digo universal que no hayas usado/i.test(textoML(r));
export const GTIN_REPETIDO = (sku: string) =>
  `Mercado Libre no la acepta porque el código de barras de ${sku || "este producto"} está repetido en otros productos tuyos ` +
  "(otros tamaños o colores). Corregilo en sus publicaciones de Mercado Libre (el código real o «El producto no tiene " +
  "código registrado») y volvé a intentar. Se siguió con los demás.";

export const faltaFamilia = (r: Respuesta) => /family_name must not be blank/i.test(JSON.stringify(r.body ?? ""));

// Nombre del producto para ML (máx. 60): el de la publicación de origen sin el color/talle de la variante al final
// (ML se lo agrega), cortado en una palabra entera.
export function nombreFamilia(origen: any, up: string): string {
  let t = String(origen.family_name || origen.title || "").replace(/\s+/g, " ").trim();
  const sinAc = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const valores = ((variante(origen, up)?.attribute_combinations ?? []) as any[]).map((a) => String(a.value_name ?? "").trim()).filter(Boolean);
  for (const v of valores.sort((a, b) => b.length - a.length)) {
    if (sinAc(t).endsWith(" " + sinAc(v))) t = t.slice(0, t.length - v.length).replace(/[\s\-–,·]+$/, "").trim();
  }
  if (t.length <= 60) return t;
  const corte = t.slice(0, 61), sp = corte.lastIndexOf(" ");
  return (sp > 30 ? corte.slice(0, sp) : t.slice(0, 60)).replace(/[\s\-–,·]+$/, "");
}

const variante = (item: any, up: string) => (item.variations ?? []).find((v: any) => v.user_product_id === up);
const esDelProducto = (item: any, up: string) => item.user_product_id === up || !!variante(item, up);

async function leer(d: Deps, up: unknown) {
  const p = typeof up === "string" && /^MLAU\d+$/.test(up) ? await d.producto(up) : null;
  if (!p) throw new Pedido("No encontré ese producto. Actualizá la pantalla.");
  const vendedor = await d.vendedor();
  const encontradas = await Promise.all([...new Set<string>([p.up, ...(p.ups ?? [])])].map(async (u) => {
    const r = await d.ml("GET", `/users/${vendedor}/items/search?user_product_id=${u}&limit=50`);
    if (r.status !== 200) throw new Pedido(`No pude ver las publicaciones del producto. ${textoML(r)}`, true);
    return (r.body?.results ?? []) as string[];
  }));
  const ids = [...new Set<string>([p.origen_item, ...encontradas.flat()])];
  const items = await Promise.all(ids.map(async (id) => {
    const r = await d.ml("GET", `/items/${id}?include_attributes=all`);
    // Con una publicación sin leer se podría crear una opción que ya existe.
    if (r.status !== 200) throw new Pedido(`No pude leer la publicación ${id}. ${textoML(r)}`);
    return r.body;
  }));
  return { p, items };
}

export async function revisar(d: Deps, pedido: { up: unknown }) {
  const { p, items } = await leer(d, pedido.up);
  const config = await d.config();
  const origen = items.find((i) => i.id === p.origen_item);
  const vivas = items.filter((i) => i.status !== "closed");
  const tienen = [...new Set([...p.tienen, ...vivas.map(opcionDe).filter(Boolean)])] as string[];
  const problemas: string[] = [];
  const v = variante(origen, p.up);
  const stock = Number((v ?? origen).available_quantity ?? 0);
  if (origen.status !== "active") problemas.push("La publicación de la que sale el precio ya no está activa.");
  else if (!esDelProducto(origen, p.up)) problemas.push("La publicación de origen ya no es de este producto.");
  else if (!(stock > 0)) problemas.push("No tiene stock.");
  const venta = await d.ml("GET", `/items/${origen.id}/sale_price?context=channel_marketplace`);
  const lista = Number(v?.price ?? origen.price), hoy = Number(venta.body?.amount) > 0 ? Number(venta.body.amount) : null;
  if (config.base === "hoy" && (venta.status !== 200 || !hoy)) problemas.push("No pude leer el precio de hoy.");
  const actual = { ...p, origen_lista: lista, origen_hoy: hoy };

  const precios: Record<string, { precio: number; cargo: number | null; te_queda: number | null }> = {};
  for (const o of OPCIONES.filter((x) => !tienen.includes(x))) {
    const precio = precioNuevo(actual, o, config);
    const { listing_type_id, etiqueta } = (EN_ML as any)[o];
    const r = await d.ml("GET", `/sites/MLA/listing_prices?price=${precio}&listing_type_id=${listing_type_id}&category_id=${origen.category_id}${etiqueta ? `&tags=${etiqueta}` : ""}`);
    const fila = Array.isArray(r.body) ? r.body[0] : r.body;
    const cargo = r.status === 200 && Number.isFinite(Number(fila?.sale_fee_amount)) ? Number(fila.sale_fee_amount) : null;
    precios[o] = { precio, cargo, te_queda: cargo == null ? null : Math.round(precio - cargo) };
  }
  return {
    up: p.up, titulo: p.titulo, variante: p.variante, sku: p.sku, tienen, precios, problemas, stock,
    origen: { id: origen.id, opcion: p.origen_opcion, lista, hoy }, item: origen,
  };
}

// Solo las condiciones de venta: fotos, ficha y condición las pone el producto, y ML rechaza el pedido si se mandan.
export function cuerpoNuevo(origen: any, up: string, precio: number, opcion: string) {
  const { listing_type_id, etiqueta } = (EN_ML as any)[opcion];
  const envio = origen.shipping ?? {};
  return {
    category_id: origen.category_id,
    currency_id: "ARS",
    price: precio,
    listing_type_id,
    buying_mode: "buy_it_now",
    channels: ["marketplace"],
    // Sin INSTALLMENTS_CAMPAIGN: si el origen es de 3 o 12 cuotas lo trae, y ML rechaza mandarlo ("Not allowed to modify
    // sale term", 15/12/2026). La campaña de la publicación nueva la pone la etiqueta.
    sale_terms: (origen.sale_terms ?? []).filter((s: any) => s.value_name && s.id !== "INSTALLMENTS_CAMPAIGN")
      .map((s: any) => ({ id: s.id, value_name: s.value_name })),
    shipping: { mode: envio.mode ?? "me2", free_shipping: !!envio.free_shipping },
    // El stock es del producto y lo comparten sus publicaciones: se manda el mismo. El de Full lo maneja ML.
    ...(envio.logistic_type === "fulfillment" ? {} : { available_quantity: Number((variante(origen, up) ?? origen).available_quantity) }),
    ...(etiqueta ? { tags: [etiqueta] } : {}),
  };
}

const skuDe = (item: any) => (item.attributes ?? []).find((a: any) => a.id === "SELLER_SKU")?.value_name || item.seller_custom_field || null;

// Sin SKU la publicación nueva no se sincroniza con el stock ni cuenta en las ventas: si no lo heredó, se le pone.
async function asegurarSku(d: Deps, item: any, sku: string): Promise<string | null> {
  if (!sku || skuDe(item)) return null;
  const r = await d.ml("PUT", `/items/${item.id}`, { attributes: [{ id: "SELLER_SKU", value_name: sku }] }).catch(() => null);
  return r?.status === 200 ? null : `Se publicó, pero quedó sin SKU: cargale ${sku} en Mercado Libre.${r ? ` ${textoML(r)}` : ""}`;
}

function comoQuedo(item: any, up: string, opcion: string): string | null {
  if (!esDelProducto(item, up)) return "quedó como un producto aparte, así que no compartiría el stock";
  const real = opcionDe(item);
  return real === opcion ? null : `quedó en ${real ? (NOMBRE as any)[real] : "otra modalidad"} en vez de ${(NOMBRE as any)[opcion]}`;
}

export async function publicar(d: Deps, pedido: { up: unknown; opcion?: unknown; precio?: unknown }, quien: Quien) {
  const opcion = String(pedido.opcion);
  if (!OPCIONES.includes(opcion)) throw new Pedido("Opción de cuotas desconocida.");
  const hoy = await revisar(d, pedido);
  if (hoy.tienen.includes(opcion)) throw new Pedido(`Ese producto ya tiene ${(NOMBRE as any)[opcion]}.`);
  if (hoy.problemas.length) throw new Pedido(hoy.problemas.join(" "));
  const precio = Number(pedido.precio), sugerido = hoy.precios[opcion].precio;
  if (!(precio >= sugerido * 0.85 && precio <= sugerido * 1.5)) {
    throw new Pedido(`El precio quedó muy lejos del propuesto hoy (${sugerido}). Volvé a revisar el producto.`);
  }
  const previa = await d.publicacion(hoy.up, opcion);
  const ocupada = "Esa opción ya se publicó o se está publicando.";
  if (previa || !(await d.tomar({ up: hoy.up, opcion, sku: hoy.sku, titulo: hoy.titulo, precio, publicado_por: quien.nombre }))) throw new Pedido(ocupada);

  const dudar = async (aviso: string, extra: Record<string, unknown> = {}): Promise<never> => {
    await d.cambiar(hoy.up, opcion, { estado: "revisar", aviso, ...extra });
    throw new Pedido(aviso, true);
  };
  const dudoso = "No sé si Mercado Libre llegó a crear la publicación. Buscala en tus publicaciones antes de volver a intentar.";
  let creado: Respuesta;
  const cuerpo = cuerpoNuevo(hoy.item, hoy.up, precio, opcion);
  try {
    creado = await d.ml("POST", `/user-products/${hoy.up}/items`, cuerpo);
    // Productos que solo estaban en publicaciones viejas con variantes: su producto de ML no tiene nombre de familia y
    // ML lo pide (15/12/2026, «family_name must not be blank»). Se reintenta una vez con el nombre de la publicación.
    if (creado.status === 400 && faltaFamilia(creado)) {
      creado = await d.ml("POST", `/user-products/${hoy.up}/items`, { ...cuerpo, family_name: nombreFamilia(hoy.item, hoy.up) });
    }
  } catch {
    return await dudar(dudoso);
  }
  if (creado.status === 0 || creado.status >= 500) return await dudar(`${dudoso} ${textoML(creado)}`);
  if (creado.status >= 300) {
    await d.soltar(hoy.up, opcion);
    if (esGtinRepetido(creado)) throw new Pedido(GTIN_REPETIDO(hoy.sku), false);
    throw new Pedido(textoML(creado), true);
  }
  const id = [creado.body?.id, creado.body?.item_id, creado.body?.items?.[0]?.id].find((x) => typeof x === "string" && /^MLA\d+$/.test(x));
  if (!id) return await dudar(`Mercado Libre aceptó la publicación pero no devolvió su número: ${JSON.stringify(creado.body).slice(0, 300)}`);

  let item: any = null, mal: string | null = "no pude volver a leerla";
  for (let intento = 0; intento < 3 && mal; intento++) {
    if (intento) await d.esperar(3000);
    const r = await d.ml("GET", `/items/${id}`).catch(() => null);
    if (r?.status === 200) { item = r.body; mal = comoQuedo(item, hoy.up, opcion); }
  }
  if (mal) {
    const pausa = await d.ml("PUT", `/items/${id}`, { status: "paused" }).catch(() => null);
    return await dudar(`La publicación ${id} se creó pero ${mal}. ${pausa?.status === 200 ? "La dejé pausada." : "No pude pausarla: pausala en Mercado Libre."}`, { ml_item_id: id });
  }
  const aviso = await asegurarSku(d, item, hoy.sku);
  return { publicacion: await d.cambiar(hoy.up, opcion, { estado: "publicada", ml_item_id: id, permalink: item.permalink ?? null, aviso }) };
}

// Para destrabar una que quedó en duda, después de mirar en Mercado Libre.
export async function liberar(d: Deps, pedido: { up: unknown; opcion?: unknown }) {
  const f = await d.publicacion(String(pedido.up), String(pedido.opcion));
  if (!f || f.estado === "publicada") throw new Pedido("No hay nada para destrabar. Actualizá la pantalla.");
  await d.soltar(f.up, f.opcion);
  return { ok: true };
}

export async function ajustes(d: Deps, pedido: Record<string, unknown>, quien: Quien) {
  const campos: Record<string, unknown> = {};
  for (const k of ["recargo_3", "recargo_6", "recargo_12"]) {
    const n = Number(pedido[k]);
    if (pedido[k] === "" || pedido[k] == null || !(n >= 0 && n <= 100)) throw new Pedido("Cada recargo tiene que estar entre 0 y 100 %.");
    campos[k] = n;
  }
  if (pedido.base !== "hoy" && pedido.base !== "lista") throw new Pedido("Elegí de qué precio partir.");
  return { config: await d.guardarConfig({ ...campos, base: pedido.base, actualizado_por: quien.nombre, actualizado_at: new Date().toISOString() }) };
}
