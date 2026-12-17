// supabase/functions/ingreso-api/logic.ts
//
// Lógica pura (sin red ni base) de «Ingreso de mercadería»: cómo se muestra cada variante de Ecomm-App, el orden de
// los resultados de búsqueda, la clave que evita sumar dos veces, qué estado queda después de cada movimiento y qué
// variante de Ecomm-App puede ser la que se dio de alta. Se prueba con `deno test supabase/functions/ingreso-api/`.

import type { ResultadoEcomm } from "../rev-sync/logic.ts";

/** Minúsculas, sin acentos ni signos: para comparar lo que escribe Mati con los datos de Ecomm-App. */
export function normalizar(t: string | null | undefined): string {
  return String(t ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** El color/medida de una variante. En Ecomm-App casi siempre está al final del SKU (TT500GR-ALC + BLANCO) y la
 *  descripción de la variante suele ser el título de la publicación; por eso primero el sufijo del SKU. */
export function etiquetaVariante(codigo: string | null | undefined, sku: string, descVariante?: string | null): string {
  const c = String(codigo ?? "").trim(), s = String(sku ?? "").trim();
  if (c && s.toUpperCase().startsWith(c.toUpperCase()) && s.length > c.length) {
    return s.slice(c.length).replace(/^[-_\s/]+/, "").trim();
  }
  const d = String(descVariante ?? "").trim();
  const m = d.match(/^color\s+(.+)$/i);
  return m ? m[1] : (d.length <= 40 ? d : "");
}

export interface VarianteEcomm {
  id: number; sku: string; description?: string | null; variant_description?: string | null; image_url?: string | null;
  is_combo?: boolean; total_stock?: number | null; warehouses?: { id: number; stock: number }[];
}
export interface ProductoEcomm { code?: string | null; description?: string | null; variants: VarianteEcomm[] }

export interface Variante {
  sku: string; variant_id: number; variante: string; imagen: string | null; stock: number | null; combo: boolean; coincide: boolean;
}
export interface Producto { codigo: string; nombre: string; imagen: string | null; variantes: Variante[] }

/** Agrupa la respuesta de Ecomm-App por producto. Dentro de cada producto van primero las variantes que coinciden con
 *  TODAS las palabras buscadas (así "toalla 500 blanco" pone arriba la blanca) y los productos con alguna coincidencia
 *  completa antes que el resto. */
export function armarResultados(items: ProductoEcomm[], q: string, depositoId: number): Producto[] {
  const palabras = normalizar(q).split(" ").filter(Boolean);
  const out = items.map((p) => {
    const codigo = String(p.code ?? "").trim();
    const nombre = String(p.description ?? p.variants[0]?.description ?? codigo).trim();
    const variantes = p.variants.map((v) => {
      const variante = etiquetaVariante(codigo, v.sku, v.variant_description);
      const texto = normalizar(`${nombre} ${v.sku} ${variante} ${v.variant_description ?? ""}`);
      const dep = v.warehouses?.find((w) => w.id === depositoId);
      return {
        sku: v.sku, variant_id: v.id, variante, imagen: v.image_url || null,
        stock: dep ? dep.stock : (v.total_stock ?? null), combo: !!v.is_combo,
        coincide: palabras.every((w) => texto.includes(w)),
      };
    });
    variantes.sort((a, b) => Number(b.coincide) - Number(a.coincide) || a.variante.localeCompare(b.variante, "es"));
    return { codigo, nombre, imagen: variantes.find((v) => v.imagen)?.imagen ?? null, variantes };
  });
  // Primero lo que coincide del todo; los productos que son solo combos (no se les carga stock) al final.
  const peso = (p: Producto) => (p.variantes.some((v) => v.coincide && !v.combo) ? 2 : 0) + (p.variantes.every((v) => v.combo) ? 0 : 1);
  return out.map((p, i) => ({ p, i })).sort((a, b) => peso(b.p) - peso(a.p) || a.i - b.i).map((x) => x.p);
}

/** Una clave por línea de ingreso: reintentar la carga (doble toque, corte de señal) nunca suma dos veces.
 *  Ecomm-App acepta letras, números y `. _ : # -`, hasta 100 caracteres. */
export function claveItem(ingresoId: number, itemId: number, alta = false): string {
  return `ingreso-${alta ? "alta-" : ""}${ingresoId}-${itemId}`;
}

/** Motivo que queda escrito en Ecomm-App (1–200 caracteres). */
export function motivoIngreso(ingresoId: number, quien: string, proveedor?: string | null): string {
  const p = String(proveedor ?? "").trim();
  return `Ingreso de mercadería #${ingresoId} · ${quien.trim() || "depósito"}${p ? ` · ${p}` : ""}`.slice(0, 200);
}

export type EstadoItem = "a_cargar" | "cargado" | "error" | "a_revisar";

/** Qué estado queda una línea después de pedirle a Ecomm-App que sume. `outcome_unknown` NO se reintenta con otra
 *  clave (podría sumar dos veces): queda «a revisar» y se mira el stock a mano. */
export function estadoTrasMovimiento(res: ResultadoEcomm, codigoError: string | null): { estado: EstadoItem; detalle: string | null } {
  switch (res.resultado) {
    case "aplicada": case "aplicada_parcial": return { estado: "cargado", detalle: null };
    case "reintentar_misma_clave": return { estado: "a_cargar", detalle: "Ecomm-App está ocupado: se vuelve a intentar." };
    case "rechazada": {
      const motivos: Record<string, string> = {
        insufficient_stock: "el stock quedaría negativo",
        expected_stock_conflict: "el stock cambió mientras se cargaba",
        central_not_applied: "no se pudo aplicar en el stock central",
      };
      return { estado: "error", detalle: `Ecomm-App no lo aceptó: ${motivos[res.motivo] ?? res.motivo}.` };
    }
    default: {
      const textos: Record<string, string> = {
        VARIANT_NOT_FOUND: "Ese producto ya no existe en Ecomm-App.",
        COMBO_STOCK_NOT_EDITABLE: "Es un combo: hay que cargar cada producto por separado.",
        DEPOSIT_NOT_FOUND: "El depósito no existe en Ecomm-App.",
        SCOPE_INSUFICIENTE: "La conexión con Ecomm-App no tiene permiso para mover stock.",
      };
      if (codigoError && textos[codigoError]) return { estado: "error", detalle: textos[codigoError] };
      if (codigoError) return { estado: "error", detalle: `Ecomm-App respondió ${codigoError}.` };
      return { estado: "a_revisar", detalle: "No se sabe si Ecomm-App lo sumó: revisar el stock antes de volver a cargarlo." };
    }
  }
}

/** Estado del ingreso cuando ya no queda nada por cargar. */
export function estadoIngreso(estados: string[]): "cargando" | "cargado" | "con_errores" {
  if (estados.includes("a_cargar")) return "cargando";
  return estados.some((e) => e === "error" || e === "a_revisar") ? "con_errores" : "cargado";
}

export interface Pendiente { tipo: "variante_nueva" | "producto_nuevo"; sku?: string | null; nombre: string; variante?: string | null; codigo_madre?: string | null; skus_conocidos?: string[] | null }
export interface Candidato { codigo: string; nombre: string; sku: string; variante: string; imagen: string | null; stock: number | null; probable: boolean }

/** Variantes de Ecomm-App que pueden ser el alta de un pendiente. Variante nueva: solo variantes del mismo producto que
 *  no existían al contar; «probable» si el color/medida escrito coincide. Producto nuevo: el SKU de la etiqueta si
 *  coincide, si no las variantes cuyo texto tiene todas las palabras de la descripción. Nunca combos. */
export function candidatosAlta(p: Pendiente, productos: Producto[]): Candidato[] {
  const out: Candidato[] = [];
  const conocidos = new Set((p.skus_conocidos ?? []).map((s) => s.toUpperCase()));
  const skuEtiqueta = String(p.sku ?? "").trim().toUpperCase();
  const palabrasVar = normalizar(p.variante).split(" ").filter(Boolean);
  const palabrasNombre = normalizar(p.nombre).split(" ").filter((w) => w.length > 1);
  for (const prod of productos) {
    if (p.tipo === "variante_nueva" && prod.codigo.toUpperCase() !== String(p.codigo_madre ?? "").toUpperCase()) continue;
    for (const v of prod.variantes) {
      if (v.combo) continue;
      if (p.tipo === "variante_nueva" && conocidos.has(v.sku.toUpperCase())) continue;
      const texto = normalizar(`${prod.nombre} ${v.sku} ${v.variante}`);
      const probable = skuEtiqueta
        ? v.sku.toUpperCase() === skuEtiqueta
        : p.tipo === "variante_nueva"
          ? palabrasVar.length > 0 && palabrasVar.every((w) => texto.includes(w))
          : palabrasNombre.length > 0 && palabrasNombre.every((w) => texto.includes(w));
      if (p.tipo === "producto_nuevo" && skuEtiqueta && !probable && out.length >= 8) continue;
      out.push({ codigo: prod.codigo, nombre: prod.nombre, sku: v.sku, variante: v.variante, imagen: v.imagen, stock: v.stock, probable });
    }
  }
  out.sort((a, b) => Number(b.probable) - Number(a.probable));
  return out.slice(0, 8);
}
