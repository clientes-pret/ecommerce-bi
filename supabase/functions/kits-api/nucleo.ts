// Publicación de kits virtuales en Mercado Libre. La red y la base entran por `Deps`, así se prueba sin tocar nada.
//
// Protecciones: antes de publicar se vuelve a leer cada producto (activo y con el mismo precio que se revisó en
// pantalla); la fila se "toma" para que dos clics no publiquen dos veces; si no se sabe si Mercado Libre llegó a crear
// el kit, queda trabada hasta que una persona lo mire en ML.
// deno-lint-ignore-file no-explicit-any

// `frenar`: el problema no es solo de este kit (Mercado Libre lo rechazó o no se sabe qué pasó): una tanda se detiene.
export class Pedido extends Error {
  constructor(mensaje: string, public frenar = false) {
    super(mensaje);
  }
}

export const DESCUENTO = 0.10;
export const precioKit = (suma: number) => Math.floor(suma * (1 - DESCUENTO));

export type Respuesta = { status: number; body: any };
export type Foto = { bytes: Uint8Array; nombre: string; tipo: string };
export type Deps = {
  ml: (metodo: string, path: string, cuerpo?: unknown) => Promise<Respuesta>;
  subirFoto: (foto: Foto) => Promise<Respuesta>;
  vendedor: () => Promise<string>;
  leer: (id: number) => Promise<any | null>;
  // Cambia la fila solo si está en uno de esos estados; devuelve la fila nueva o null.
  cambiar: (id: number, desde: string[], campos: Record<string, unknown>) => Promise<any | null>;
};
export type Quien = { nombre: string };

const FOTO_MAX = 10 * 1024 * 1024;

export function textoML(r: Respuesta): string {
  const b = r.body ?? {};
  const causas = (Array.isArray(b.cause) ? b.cause : []).map((c: any) => (typeof c === "string" ? c : c?.message || c?.code || c?.detail)).filter(Boolean);
  const texto = [b.message || b.error, ...causas].filter(Boolean).join(" · ");
  return `Mercado Libre respondió ${r.status}${texto ? `: ${texto}` : ""}`.slice(0, 900);
}

async function fila(d: Deps, id: unknown) {
  const n = Number(id);
  const f = Number.isInteger(n) && n > 0 ? await d.leer(n) : null;
  if (!f) throw new Pedido("No encontré ese kit.");
  return f;
}

// Lee cada producto como está ahora en Mercado Libre.
export async function revisar(d: Deps, pedido: { id: unknown }) {
  const f = await fila(d, pedido.id);
  const problemas: string[] = [];
  const componentes = await Promise.all(f.componentes.map(async (c: any) => {
    const [item, venta] = await Promise.all([
      d.ml("GET", `/items/${c.item_id}`),
      d.ml("GET", `/items/${c.item_id}/sale_price?context=channel_marketplace`),
    ]);
    if (item.status !== 200 || venta.status !== 200 || !(venta.body?.amount > 0)) {
      problemas.push(`No pude leer ${c.sku || c.item_id} en Mercado Libre.`);
      return { ...c, error: true };
    }
    if (item.body.status !== "active") problemas.push(`${c.sku || c.item_id}: la publicación no está activa.`);
    return { ...c, precio: venta.body.amount, precio_base: item.body.price, estado_ml: item.body.status };
  }));
  const suma = Math.round(componentes.reduce((s: number, c: any) => s + Number(c.precio), 0) * 100) / 100;
  return { id: f.id, titulo: f.titulo, componentes, suma_hoy: suma, precio_kit: precioKit(suma), problemas };
}

export function cuerpoKit(f: any, titulo: string, precio: number, miniatura: { id: string; secure_url?: string } | null) {
  return {
    family_name: titulo,
    channels: ["marketplace"],
    price: precio,
    currency_id: "ARS",
    listing_type_id: f.componentes[0].tipo_publicacion || "gold_special",
    ...(miniatura ? { thumbnail: miniatura } : {}),
    // El primero es el principal: el kit hereda su categoría. Precio manual (el 10 % ya está aplicado).
    bundle: { type: "kit", components: f.componentes.map((c: any) => ({ type: "user_product", user_product_id: c.up, quantity: 1, automatic_price: null })) },
  };
}

export function validarFoto(foto: Foto) {
  if (!["image/jpeg", "image/png"].includes(foto.tipo)) throw new Pedido("La imagen tiene que ser JPG o PNG.");
  if (!foto.bytes.length || foto.bytes.length > FOTO_MAX) throw new Pedido("La imagen tiene que pesar menos de 10 MB.");
}

async function idDeItem(d: Deps, body: any): Promise<string | null> {
  const directo = [body?.id, body?.item_id, body?.items?.[0]?.id, body?.item?.id].find((x) => typeof x === "string" && /^ML[A-Z]\d+$/.test(x));
  if (directo) return directo;
  const up = [body?.user_product_id, body?.id].find((x) => typeof x === "string" && /^ML[A-Z]U\d+$/.test(x));
  if (!up) return null;
  const r = await d.ml("GET", `/users/${await d.vendedor()}/items/search?user_product_id=${up}`);
  return r.body?.results?.[0] ?? null;
}

// Pone la imagen como primera foto de la publicación, sin sacar las que ya tiene.
async function ponerFoto(d: Deps, itemId: string, fotoId: string): Promise<string | null> {
  const item = await d.ml("GET", `/items/${itemId}`);
  if (item.status !== 200) return textoML(item);
  const otras = (item.body.pictures ?? []).filter((p: any) => p.id !== fotoId).map((p: any) => ({ id: p.id }));
  const r = await d.ml("PUT", `/items/${itemId}`, { pictures: [{ id: fotoId }, ...otras].slice(0, 12) });
  return r.status === 200 ? null : textoML(r);
}

export async function publicar(d: Deps, pedido: { id: unknown; titulo?: unknown; precio?: unknown; suma_revisada?: unknown }, foto: Foto | null, quien: Quien) {
  const f = await fila(d, pedido.id);
  if (f.estado !== "propuesta") throw new Pedido("Ese kit ya no está como propuesta. Actualizá la pantalla.");
  const titulo = String(pedido.titulo ?? "").replace(/\s+/g, " ").trim();
  if (titulo.length < 5 || titulo.length > 60) throw new Pedido("El título tiene que tener entre 5 y 60 letras.");
  const precio = Number(pedido.precio);
  if (foto) validarFoto(foto);

  const hoy = await revisar(d, { id: f.id });
  if (hoy.problemas.length) throw new Pedido(hoy.problemas.join(" "));
  if (Math.abs(hoy.suma_hoy - Number(pedido.suma_revisada)) > 1) throw new Pedido("Cambió el precio de algún producto desde que lo revisaste. Volvé a abrir el kit.");
  if (!(precio > 0) || precio > hoy.suma_hoy) throw new Pedido("El precio del kit tiene que ser mayor a cero y no superar la suma de los productos.");

  if (!(await d.cambiar(f.id, ["propuesta"], { estado: "publicando", aviso: null, titulo_publicado: titulo, precio_publicado: precio, publicado_por: quien.nombre }))) {
    throw new Pedido("Ese kit ya se está publicando.");
  }
  const soltar = async (aviso: string) => { await d.cambiar(f.id, ["publicando"], { estado: "propuesta", aviso }); throw new Pedido(aviso, true); };

  let miniatura: { id: string; secure_url?: string } | null = f.componentes[0].foto_id ? { id: f.componentes[0].foto_id, secure_url: f.componentes[0].foto } : null;
  let fotoId: string | null = null;
  if (foto) {
    let r: Respuesta;
    try { r = await d.subirFoto(foto); } catch { return await soltar("No se pudo subir la imagen. No se publicó nada."); }
    if (!r.body?.id) return await soltar(`No se pudo subir la imagen (no se publicó nada). ${textoML(r)}`);
    fotoId = r.body.id;
    miniatura = { id: r.body.id, secure_url: r.body.variations?.[0]?.secure_url };
  }

  const dudoso = "No sé si Mercado Libre llegó a crear el kit. Buscalo en tus publicaciones antes de volver a intentar.";
  let creado: Respuesta;
  try {
    creado = await d.ml("POST", "/items/kits", cuerpoKit(f, titulo, precio, miniatura));
  } catch {
    await d.cambiar(f.id, ["publicando"], { aviso: dudoso });
    throw new Pedido(dudoso, true);
  }
  if (creado.status >= 500 || creado.status === 0) {
    const aviso = `${dudoso} ${textoML(creado)}`;
    await d.cambiar(f.id, ["publicando"], { aviso });
    throw new Pedido(aviso, true);
  }
  if (creado.status >= 300) return await soltar(textoML(creado));

  const itemId = await idDeItem(d, creado.body);
  let permalink: string | null = creado.body?.permalink ?? null;
  const avisos: string[] = [];
  if (!itemId) avisos.push(`Mercado Libre aceptó el kit pero no devolvió el número de publicación: ${JSON.stringify(creado.body).slice(0, 300)}`);
  else if (!permalink) permalink = (await d.ml("GET", `/items/${itemId}`)).body?.permalink ?? null;
  let fotoPuesta = false;
  if (itemId && fotoId) {
    const error = await ponerFoto(d, itemId, fotoId);
    if (error) avisos.push(`El kit se publicó pero no se pudo poner tu imagen. ${error}`);
    else fotoPuesta = true;
  }
  const nueva = await d.cambiar(f.id, ["publicando"], {
    // Los precios por producto que se guardan son los recién leídos: los mismos que suman `suma_hoy`.
    estado: "publicada", ml_item_id: itemId, permalink, foto_propia: fotoPuesta, suma_hoy: hoy.suma_hoy, componentes: hoy.componentes,
    publicado_at: new Date().toISOString(), aviso: avisos.join(" ") || null,
  });
  return { kit: nueva, avisos };
}

export async function subirImagen(d: Deps, pedido: { id: unknown }, foto: Foto | null) {
  const f = await fila(d, pedido.id);
  if (f.estado !== "publicada" || !f.ml_item_id) throw new Pedido("Ese kit todavía no tiene publicación.");
  if (!foto) throw new Pedido("Elegí una imagen.");
  validarFoto(foto);
  const r = await d.subirFoto(foto);
  if (!r.body?.id) throw new Pedido(`No se pudo subir la imagen. ${textoML(r)}`);
  const error = await ponerFoto(d, f.ml_item_id, r.body.id);
  if (error) {
    await d.cambiar(f.id, ["publicada"], { aviso: error });
    throw new Pedido(`No se pudo poner la imagen en la publicación. ${error}`);
  }
  return { kit: await d.cambiar(f.id, ["publicada"], { foto_propia: true, aviso: null }) };
}

export async function marcar(d: Deps, accion: "descartar" | "restaurar" | "liberar", pedido: { id: unknown }, quien: Quien) {
  const f = await fila(d, pedido.id);
  const [desde, campos] = accion === "descartar"
    ? [["propuesta"], { estado: "descartada", descartado_por: quien.nombre, descartado_at: new Date().toISOString() }]
    : accion === "restaurar"
    ? [["descartada"], { estado: "propuesta", descartado_por: null, descartado_at: null }]
    : [["publicando"], { estado: "propuesta", aviso: null }];
  const nueva = await d.cambiar(f.id, desde as string[], campos);
  if (!nueva) throw new Pedido("Ese kit cambió de estado. Actualizá la pantalla.");
  return { kit: nueva };
}
