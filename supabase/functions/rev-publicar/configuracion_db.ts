// Lectura y guardado de la configuración de cada revendedor (fotos finales + descripción de la empresa).
// Lógica de validación y armado: configuracion.ts. Acá solo la base y el almacenamiento.
import { leerConfiguracion, supabase } from "./nucleo.ts";
import { MAX_FOTOS_FINALES, validarDescripcionEmpresa, validarFoto } from "./configuracion.ts";

type Json = Record<string, unknown>;

async function guardar(revId: number, cambios: Json, por: string) {
  const { error } = await supabase.from("rev_configuracion").upsert({ revendedor_id: revId, ...cambios, actualizado_at: new Date().toISOString(), actualizado_por: por }, { onConflict: "revendedor_id" });
  if (error) throw new Error("No se pudo guardar: " + error.message);
}

/** POST /configuracion/leer */
export async function verConfiguracion(revId: number) {
  return { ok: true, ...(await leerConfiguracion(revId)) };
}

/** POST /configuracion/descripcion — vacío la borra. */
export async function guardarDescripcion(revId: number, texto: unknown, por: string) {
  const r = validarDescripcionEmpresa(texto);
  if (!r.ok) throw new Error(r.error);
  await guardar(revId, { descripcion_empresa: r.valor }, por);
  return { ok: true, descripcion_empresa: r.valor };
}

/** POST /configuracion/foto — `lugar` 1 o 2; con `quitar` la saca. La foto va al bucket público rev-fotos. */
export async function guardarFotoFinal(revId: number, b: Json, por: string) {
  const lugar = Number(b.lugar);
  if (!Number.isInteger(lugar) || lugar < 1 || lugar > MAX_FOTOS_FINALES) throw new Error("La foto tiene que ser la 1 o la 2.");
  const col = lugar === 1 ? "foto1_url" : "foto2_url";
  if (b.quitar === true) {
    await guardar(revId, { [col]: null }, por);
    return { ok: true, url: null };
  }
  let bytes: Uint8Array;
  try { bytes = Uint8Array.from(atob(String(b.base64 ?? "")), (ch) => ch.charCodeAt(0)); } catch { throw new Error("No pude leer la foto."); }
  const v = validarFoto(bytes);
  if (!v.ok) throw new Error(v.error);
  const ruta = `${revId}/foto${lugar}-${Date.now()}.${v.valor.ext}`;
  const { error } = await supabase.storage.from("rev-fotos").upload(ruta, bytes, { contentType: v.valor.tipo, upsert: true });
  if (error) throw new Error("No se pudo subir la foto: " + error.message);
  const url = supabase.storage.from("rev-fotos").getPublicUrl(ruta).data.publicUrl;
  await guardar(revId, { [col]: url }, por);
  return { ok: true, url };
}
