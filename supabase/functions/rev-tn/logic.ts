// supabase/functions/rev-tn/logic.ts
//
// Lógica pura (sin red ni base) de revendedores en Tienda Nube: firma de los avisos, vínculos por SKU y cómo se arma
// el envío de stock. Tests: deno test supabase/functions/rev-tn/logic_test.ts

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, "0")).join("");

async function hmacHex(secreto: string, texto: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secreto), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(texto)));
}

/** Comparación en tiempo constante (que no se pueda adivinar la firma midiendo cuánto tarda). */
function iguales(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** Los avisos de Tienda Nube vienen firmados: HMAC-SHA256 del cuerpo crudo con el secreto de la app, en hex
 *  (header x-linkedstore-hmac-sha256). Sin firma válida no se hace nada. */
export async function firmaValida(cuerpo: string, firma: string | null, secreto: string): Promise<boolean> {
  if (!firma || !secreto) return false;
  return iguales(await hmacHex(secreto, cuerpo), firma.trim().toLowerCase());
}

// ── state del OAuth: lleva la invitación, firmado y con vencimiento (mismo esquema que rev-prueba para ML) ─────────
export const STATE_VIDA_MS = 30 * 60 * 1000;

export async function crearState(invitacion: number, secreto: string, ahora = Date.now()): Promise<string> {
  const base = `${crypto.randomUUID()}.${ahora}.${invitacion}`;
  return `${base}.${await hmacHex(secreto, base)}`;
}

export async function invitacionDelState(state: string, secreto: string, ahora = Date.now()): Promise<number | null> {
  const partes = state.split(".");
  if (partes.length !== 4) return null;
  const [nonce, ts, inv, firma] = partes;
  if (!iguales(firma, await hmacHex(secreto, `${nonce}.${ts}.${inv}`))) return null;
  const edad = ahora - Number(ts), id = Number(inv);
  return Number.isFinite(edad) && edad >= 0 && edad < STATE_VIDA_MS && Number.isInteger(id) && id > 0 ? id : null;
}

// ── Vínculos ────────────────────────────────────────────────────────────────────────────────────────────────────
export interface VarianteTN { id: number; sku?: string | null }
export interface ProductoTN { id: number; variants?: VarianteTN[] }
export interface Vinculo { variant_id: number; sku: string; vinculo: "creada" | "auto" | "manual" }

/** Qué vínculos de UN producto ya no sirven (regla del usuario, 10/12/2026): en Tienda Nube solo se vincula lo que el
 *  revendedor publica desde su panel ('creada') o vincula a mano ('manual'); NUNCA se vincula solo por coincidir el
 *  SKU, ni se recorre la tienda. Cuando Tienda Nube avisa que un producto vinculado cambió, se borra el vínculo de las
 *  variantes que ya no existen; lo demás no se toca (aunque el revendedor le cambie el SKU, sigue siendo lo publicado). */
export function variantesQueYaNoEstan(p: ProductoTN, existentes: Vinculo[]): number[] {
  const vivas = new Set((p.variants ?? []).map((v) => Number(v.id)));
  return existentes.filter((e) => !vivas.has(e.variant_id)).map((e) => e.variant_id);
}

// ── Envío de stock ──────────────────────────────────────────────────────────────────────────────────────────────
export const MAX_VARIANTES_POR_LLAMADA = 50; // límite de PATCH /products/stock-price

export interface Pendiente { store_id: number; product_id: number; variant_id: number; nueva: number }
export type CuerpoStock = { id: number; variants: { id: number; inventory_levels: { stock: number; location_id?: string }[] }[] }[];

/** Arma las llamadas de UNA tienda: solo stock (nunca precio), hasta 50 variantes por llamada, agrupadas por producto. */
export function llamadasDeStock(pendientes: Pendiente[], locationId?: string | null): { cuerpo: CuerpoStock; variantes: Pendiente[] }[] {
  const ordenadas = [...pendientes].sort((a, b) => a.product_id - b.product_id || a.variant_id - b.variant_id);
  const out: { cuerpo: CuerpoStock; variantes: Pendiente[] }[] = [];
  for (let i = 0; i < ordenadas.length; i += MAX_VARIANTES_POR_LLAMADA) {
    const lote = ordenadas.slice(i, i + MAX_VARIANTES_POR_LLAMADA);
    const porProducto = new Map<number, CuerpoStock[number]>();
    for (const v of lote) {
      const nivel = locationId ? { stock: Math.max(0, v.nueva), location_id: locationId } : { stock: Math.max(0, v.nueva) };
      if (!porProducto.has(v.product_id)) porProducto.set(v.product_id, { id: v.product_id, variants: [] });
      porProducto.get(v.product_id)!.variants.push({ id: v.variant_id, inventory_levels: [nivel] });
    }
    out.push({ cuerpo: [...porProducto.values()], variantes: lote });
  }
  return out;
}

/** Qué variantes confirmó Tienda Nube (`success: true`). Lo no confirmado se vuelve a intentar en la próxima corrida
 *  (no se marca como enviado): mandar el mismo stock dos veces no hace daño, darlo por enviado sin estarlo sí. */
export function confirmadas(respuesta: unknown, enviadas: Pendiente[]): Pendiente[] {
  if (!Array.isArray(respuesta)) return [];
  const ok = new Set<number>();
  for (const p of respuesta as { variants?: { id?: number; success?: boolean }[] }[]) {
    for (const v of p?.variants ?? []) if (v?.success === true) ok.add(Number(v.id));
  }
  return enviadas.filter((v) => ok.has(v.variant_id));
}

/** Nombre y dirección de la tienda a partir de GET /store (el nombre viene por idioma). */
export function datosTienda(s: { name?: Record<string, string> | string; original_domain?: string; domains?: string[] } | null) {
  const n = s?.name;
  const nombre = typeof n === "string" ? n : (n?.es ?? Object.values(n ?? {})[0] ?? null);
  const dominio = s?.domains?.[0] ?? s?.original_domain ?? null;
  return { nombre: nombre || null, url: dominio ? (dominio.startsWith("http") ? dominio : `https://${dominio}`) : null };
}

// ── Vincular por SKU a pedido del revendedor (nunca por defecto) ──────────────────────────────────────────────────
export const norm = (s: string) => s.trim().toLowerCase();
const texto = (v: unknown): string => typeof v === "string" ? v : (v && typeof v === "object" ? String((v as Record<string, string>).es ?? Object.values(v)[0] ?? "") : "");

export interface Coincidencia { product_id: number; variant_id: number; sku: string; producto: string; variante: string }

/** Variantes de la tienda del revendedor cuyo SKU está en el catálogo y que todavía no están vinculadas. Solo se calcula
 *  cuando el revendedor toca "Buscar productos con el mismo SKU"; él elige después cuáles vincular. */
export function coincidencias(
  productos: { id: number; name?: unknown; variants?: { id: number; sku?: string | null; values?: unknown[] }[] }[],
  catalogo: Set<string>,
  yaVinculadas: Set<number>,
): Coincidencia[] {
  const out: Coincidencia[] = [];
  for (const p of productos) {
    for (const v of p.variants ?? []) {
      const sku = String(v.sku ?? "").trim();
      if (!sku || !catalogo.has(norm(sku)) || yaVinculadas.has(Number(v.id))) continue;
      out.push({ product_id: Number(p.id), variant_id: Number(v.id), sku, producto: texto(p.name), variante: (v.values ?? []).map(texto).filter(Boolean).join(" / ") });
    }
  }
  return out;
}

// ── Publicar un producto del catálogo en la tienda del revendedor (fase 2) ─────────────────────────────────────────
export interface FilaPublicar {
  sku: string; nombre: string | null; titulo: string; atributos: string[] | null; valores: string[] | null;
  descripcion_html: string | null; descripcion: string | null; fotos: string[]; precio_sugerido: number | null;
  mayorista: number | null; stock: number; peso: number | null; alto: number | null; ancho: number | null; profundidad: number | null;
}

/** Cuerpo de POST /products: un producto con todas sus variantes, como está en la tienda de Pret. Precio = sugerido
 *  (el revendedor lo cambia libre después y el sistema nunca lo vuelve a tocar), costo = precio mayorista (lo que le
 *  cuesta a él), stock = ofrecido. Fotos: las de todas las variantes, sin repetir, hasta 12. */
export function productoParaPublicar(filas: FilaPublicar[], marca: string | null = null): Record<string, unknown> {
  if (!filas.length) throw new Error("No hay variantes para publicar.");
  const f0 = filas[0];
  const con = conMarca(f0.nombre || f0.titulo, f0.descripcion_html || (f0.descripcion ?? "").replace(/\n/g, "<br>"), marca);
  const atributos = f0.atributos ?? [];
  // Los valores tienen que coincidir con los atributos en todas las variantes; si no, se arma un atributo "Variante".
  const valoresOk = filas.every((f) => (f.valores ?? []).length === atributos.length);
  const unaSola = filas.length === 1;
  const attrs = valoresOk ? atributos : (unaSola ? [] : ["Variante"]);
  const valoresDe = (f: FilaPublicar) => valoresOk ? (f.valores ?? []) : (unaSola ? [] : [f.titulo || f.sku]);
  const fotos: string[] = [];
  for (const f of filas) for (const u of f.fotos ?? []) if (u && !fotos.includes(u) && fotos.length < 12) fotos.push(u);
  const num = (n: number | null) => (n != null && n > 0 ? n : undefined);
  return {
    name: { es: con.nombre },
    description: { es: con.descripcion },
    ...(con.brand ? { brand: con.brand } : {}),
    attributes: attrs.map((a) => ({ es: a })),
    images: fotos.map((src) => ({ src })),
    published: true,
    variants: filas.map((f) => ({
      sku: f.sku,
      price: f.precio_sugerido != null ? String(f.precio_sugerido) : undefined,
      cost: f.mayorista != null ? String(f.mayorista) : undefined,
      stock: Math.max(0, Math.floor(f.stock || 0)),
      values: valoresDe(f).map((v) => ({ es: v })),
      weight: num(f.peso) != null ? String(f.peso) : undefined,
      width: num(f.ancho) != null ? String(f.ancho) : undefined,
      height: num(f.alto) != null ? String(f.alto) : undefined,
      depth: num(f.profundidad) != null ? String(f.profundidad) : undefined,
    })),
  };
}

/** Después de crear el producto: qué foto le corresponde a cada variante (la primera foto de esa variante en la tienda
 *  de Pret), como id de imagen del producto nuevo. Las fotos se mandaron en el orden de `productoParaPublicar`, así que
 *  se reconocen por posición. Si todas las variantes tienen la misma foto, no hace falta asignar nada. */
export function fotosDeVariantes(
  filas: FilaPublicar[],
  imagenes: { id: number; position?: number }[],
  variantes: { id: number; sku?: string | null }[],
): { variant_id: number; image_id: number }[] {
  const orden: string[] = [];
  for (const f of filas) for (const u of f.fotos ?? []) if (u && !orden.includes(u) && orden.length < 12) orden.push(u);
  const ids = [...imagenes].sort((a, b) => (a.position ?? 0) - (b.position ?? 0)).map((i) => Number(i.id));
  const fotoDe = new Map(filas.map((f) => [f.sku.trim().toLowerCase(), f.fotos?.[0]]));
  const out: { variant_id: number; image_id: number }[] = [];
  for (const v of variantes) {
    const idx = orden.indexOf(fotoDe.get(String(v.sku ?? "").trim().toLowerCase()) ?? "");
    if (idx >= 0 && ids[idx] != null) out.push({ variant_id: Number(v.id), image_id: ids[idx] });
  }
  return new Set(out.map((x) => x.image_id)).size > 1 ? out : [];
}

/** Precios elegidos por el revendedor al publicar (por SKU). Sin precio elegido queda el sugerido. Como en Mercado
 *  Libre, no se puede publicar debajo del precio mínimo que fija Pret a Home para ese SKU. */
export function aplicarPrecios(
  filas: FilaPublicar[],
  precios: Record<string, unknown> | undefined,
  minimos: Map<string, number>,
): { filas: FilaPublicar[] } | { error: string } {
  const elegido = new Map(Object.entries(precios ?? {}).map(([k, v]) => [k.trim().toLowerCase(), Number(v)]));
  const out: FilaPublicar[] = [];
  for (const f of filas) {
    const k = f.sku.trim().toLowerCase();
    let precio = f.precio_sugerido;
    if (elegido.has(k)) {
      const p = elegido.get(k)!;
      if (!Number.isFinite(p) || p <= 0) return { error: `Revisá el precio de ${f.sku}.` };
      precio = Math.round(p * 100) / 100;
    }
    const min = minimos.get(k);
    if (min != null && precio != null && precio < min) return { error: `El precio mínimo de ${f.sku} es $ ${min.toLocaleString("es-AR")}: no se puede publicar más barato.` };
    if (precio == null) return { error: `${f.sku} no tiene precio sugerido: escribí uno.` };
    out.push({ ...f, precio_sugerido: precio });
  }
  return { filas: out };
}

// ── Marca propia del revendedor (16/12/2026, pedido para Majane Home) ─────────────────────────────────────────────
// Como en Mercado Libre: los productos de Pret a Home se publican con la marca del revendedor. Se cambian las menciones a
// Pret del nombre y la descripción; los de proveedores no nombran a Pret, así que quedan igual.

/** Marca que escribe el revendedor: 2 a 60 letras y que no sea Pret. Vacío = sin marca propia (null). */
export function marcaTienda(m: unknown): { ok: true; marca: string | null } | { ok: false; error: string } {
  const s = String(m ?? "").replace(/\s+/g, " ").trim();
  if (!s) return { ok: true, marca: null };
  if (s.length < 2 || s.length > 60) return { ok: false, error: "La marca tiene que tener entre 2 y 60 letras." };
  if (/pret/i.test(s)) return { ok: false, error: "Tu marca no puede ser Pret a Home." };
  return { ok: true, marca: s };
}

/** Reemplaza "Pret a Home", "Pretahome", "Pret." y "Pret" por la marca (misma regla que en Mercado Libre). El punto
 *  de "Pret." se conserva solo si es fin de oración (sigue mayúscula o termina el texto). */
export function reemplazarMarca(texto: string, marca: string): string {
  return texto
    .replace(/pret\s*[aà]\s*home/gi, marca)
    .replace(/pretahome/gi, marca)
    .replace(/\bpret\b\.?/gi, (m, pos: number, todo: string) => {
      const resto = todo.slice(pos + m.length);
      return marca + (m.endsWith(".") && (/^\s+[A-ZÁÉÍÓÚÑ¡¿]/.test(resto) || /^\s*$/.test(resto)) ? "." : "");
    });
}

const nombraPret = (t: string) => /pret/i.test(t);

/** Nombre, descripción y marca (campo `brand` de Tienda Nube) para un producto. Sin marca propia, o si el producto no
 *  nombra a Pret (es de un proveedor), queda todo igual y sin `brand`. Las direcciones web ("pretahome.com") se cambian
 *  igual que el resto: no tiene sentido mandar a los clientes del revendedor a la tienda de Pret. */
export function conMarca(nombre: string, descripcion: string, marca: string | null): { nombre: string; descripcion: string; brand: string | null; cambio: boolean } {
  if (!marca || !(nombraPret(nombre) || nombraPret(descripcion))) return { nombre, descripcion, brand: null, cambio: false };
  return { nombre: reemplazarMarca(nombre, marca), descripcion: reemplazarMarca(descripcion, marca), brand: marca, cambio: true };
}

/** Lo que hay que cambiar en un producto que YA está en la tienda del revendedor, leyendo lo que tiene hoy (puede
 *  haberlo editado): solo los idiomas donde aparece Pret, y la marca si estaba vacía o decía Pret. null = nada. */
export function cambiosDeMarca(
  p: { name?: Record<string, string> | null; description?: Record<string, string> | null; brand?: string | null },
  marca: string,
): Record<string, unknown> | null {
  const cuerpo: Record<string, unknown> = {};
  const cambiar = (campo: "name" | "description") => {
    const v = p[campo] ?? {};
    if (Object.values(v).some((x) => nombraPret(String(x ?? "")))) {
      cuerpo[campo] = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, reemplazarMarca(String(x ?? ""), marca)]));
    }
  };
  cambiar("name");
  cambiar("description");
  const nombra = !!(cuerpo.name || cuerpo.description);
  if ((nombra && !p.brand) || (p.brand && nombraPret(p.brand))) cuerpo.brand = marca;
  return Object.keys(cuerpo).length ? cuerpo : null;
}
