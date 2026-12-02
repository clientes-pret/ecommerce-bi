// supabase/functions/rev-publicar/configuracion.ts
//
// Configuración de cada revendedor para sus publicaciones nuevas (1/12/2026, pedido del usuario): hasta dos fotos finales y
// una descripción de la empresa que se agrega después de la descripción del producto. Lógica pura (sin red ni base): se
// prueba en configuracion_test.ts. La parte que lee y guarda está en configuracion_db.ts.
// Por ahora se aplica solo a publicaciones NUEVAS tradicionales; las de catálogo usan la ficha de Mercado Libre. Las
// funciones de acá no dependen de cómo se publica, así que más adelante sirven también para actualizar las ya publicadas.

export const MAX_DESCRIPCION_EMPRESA = 3000;
export const MAX_FOTOS_FINALES = 2;
export const LADO_MINIMO_FOTO = 500;           // Mercado Libre pide al menos 500 px de lado
export const PESO_MAXIMO_FOTO = 5 * 1024 * 1024;
export const MAX_FOTOS_PUBLICACION = 10;
export const MAX_DESCRIPCION_ML = 50000;

// Mercado Libre no permite datos de contacto ni redes en la descripción: puede pausar la publicación.
const CONTACTO: [RegExp, string][] = [
  [/<[^>]+>/, "código HTML"],
  [/(https?:\/\/|www\.|\b[\w-]+\.(com|ar|net|org|shop|store)\b)/i, "direcciones web"],
  [/[\w.+-]+@[\w-]+\.[\w.-]+/, "mails"],
  [/@\w{3,}/, "usuarios de redes (@usuario)"],
  [/\b(whats\s?app|wsp|telegram|instagram|facebook|tiktok)\b/i, "WhatsApp o redes sociales"],
];
const TELEFONO = /\+?\d[\d\s().-]{6,}\d/g;

export type Resultado<T> = { ok: true; valor: T } | { ok: false; error: string };

/** Revisa la descripción de la empresa: texto plano de hasta 3.000 letras, sin contacto ni links. Vacío = sin descripción. */
export function validarDescripcionEmpresa(v: unknown): Resultado<string | null> {
  const texto = String(v ?? "").replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!texto) return { ok: true, valor: null };
  if (texto.length > MAX_DESCRIPCION_EMPRESA) return { ok: false, error: `La descripción tiene ${texto.length} letras: el máximo es ${MAX_DESCRIPCION_EMPRESA}.` };
  for (const [re, que] of CONTACTO) {
    if (re.test(texto)) return { ok: false, error: `Mercado Libre no permite ${que} en la descripción: sacalos para que no pause tus publicaciones.` };
  }
  if ((texto.match(TELEFONO) ?? []).some((t) => t.replace(/\D/g, "").length >= 8)) {
    return { ok: false, error: "Mercado Libre no permite teléfonos en la descripción: sacalos para que no pause tus publicaciones." };
  }
  return { ok: true, valor: texto };
}

/** Tipo y medidas de una imagen JPG o PNG leyendo su encabezado. null si no es ninguna de las dos. */
export function medidasImagen(b: Uint8Array): { tipo: "image/jpeg" | "image/png"; ancho: number; alto: number } | null {
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    return { tipo: "image/png", ancho: v.getUint32(16), alto: v.getUint32(20) };
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7) || m === 0xff) { i += m === 0xff ? 1 : 2; continue; }
      const largo = (b[i + 2] << 8) | b[i + 3];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { tipo: "image/jpeg", alto: (b[i + 5] << 8) | b[i + 6], ancho: (b[i + 7] << 8) | b[i + 8] };
      }
      i += 2 + largo;
    }
  }
  return null;
}

/** Revisa una foto final: JPG o PNG, hasta 5 MB y de al menos 500 px de lado. */
export function validarFoto(bytes: Uint8Array): Resultado<{ tipo: "image/jpeg" | "image/png"; ext: "jpg" | "png" }> {
  if (!bytes.length) return { ok: false, error: "La foto está vacía." };
  if (bytes.length > PESO_MAXIMO_FOTO) return { ok: false, error: "La foto pesa más de 5 MB." };
  const m = medidasImagen(bytes);
  if (!m) return { ok: false, error: "La foto tiene que ser JPG o PNG." };
  if (Math.min(m.ancho, m.alto) < LADO_MINIMO_FOTO) return { ok: false, error: `La foto mide ${m.ancho}×${m.alto} px: Mercado Libre pide al menos ${LADO_MINIMO_FOTO} px de lado (mejor 1000 o más).` };
  return { ok: true, valor: { tipo: m.tipo, ext: m.tipo === "image/png" ? "png" : "jpg" } };
}

/** Fotos de la publicación: las del producto y, al final, las del revendedor. En total nunca más de 10: si hace falta lugar,
 *  se recortan las últimas del producto. */
export function combinarFotos(producto: string[], finales: string[], max = MAX_FOTOS_PUBLICACION): string[] {
  const propias = [...new Set(finales.filter(Boolean))].slice(0, MAX_FOTOS_FINALES);
  return [...producto.slice(0, Math.max(0, max - propias.length)), ...propias].slice(0, max);
}

/** Descripción del producto con la de la empresa después, separadas por un renglón en blanco. */
export function agregarEmpresa(descripcion: string | null, empresa: string | null, max = MAX_DESCRIPCION_ML): string | null {
  if (!empresa) return descripcion;
  const base = descripcion?.trim() ?? "";
  const sep = base ? "\n\n" : "";
  return base.slice(0, Math.max(0, max - sep.length - empresa.length)).trimEnd() + sep + empresa;
}

export interface ConfiguracionRev { descripcion_empresa: string | null; fotos: [string | null, string | null] }
