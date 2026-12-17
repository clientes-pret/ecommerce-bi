// reposicion/dashboard/ingreso/ingreso-calc.js
// Cuentas puras de «Ingreso de mercadería» (sin pantalla ni red), para poder probarlas:
//   deno test --allow-read reposicion/tests/ingreso_calc_test.js

/** "4 cajas de 10 + 3 sueltas" (o "unidades" si se contó de a 1). */
export function cajasTexto(total, porCaja) {
  if (!total) return "unidades";
  if (!porCaja || porCaja < 2) return total === 1 ? "unidad" : "unidades";
  const k = Math.floor(total / porCaja), r = total % porCaja;
  const partes = [];
  if (k) partes.push(`${k} ${k === 1 ? "caja" : "cajas"} de ${porCaja}`);
  if (r) partes.push(`${r} ${r === 1 ? "suelta" : "sueltas"}`);
  return partes.join(" + ");
}

/** Sumar o restar un toque sin bajar de 0. */
export function mover(total, paso, signo) {
  const p = Math.max(1, Math.round(paso || 1));
  return Math.max(0, total + signo * p);
}

/** Totales de lo contado: lo que se carga en Ecomm-App y lo que queda pendiente de alta. */
export function totales(items) {
  const ex = items.filter((i) => i.tipo === "existente" && i.cantidad > 0);
  const nu = items.filter((i) => i.tipo !== "existente" && i.cantidad > 0);
  const u = (l) => l.reduce((s, i) => s + i.cantidad, 0);
  return { productos: ex.length, unidades: u(ex), nuevos: nu.length, unidadesNuevas: u(nu) };
}

/** Una cantidad muy alta para una sola línea suele ser un cero de más: se avisa antes de cargar. */
export const LIMITE_SOSPECHOSO = 300;
export const sospechosa = (n) => n >= LIMITE_SOSPECHOSO;

/** Mismo producto contado dos veces (dos cajas en momentos distintos) → una sola línea. */
export function agregar(items, nuevo) {
  const clave = (i) => i.tipo === "existente" ? `e|${i.sku}` : null;
  const k = clave(nuevo);
  const i = k ? items.findIndex((x) => clave(x) === k) : -1;
  if (i < 0) return [...items, nuevo];
  const copia = items.slice();
  copia[i] = { ...copia[i], cantidad: copia[i].cantidad + nuevo.cantidad, por_caja: nuevo.por_caja ?? copia[i].por_caja };
  return copia;
}

function nombreLinea(i) {
  const v = i.variante ? ` ${i.variante}` : "";
  return `${i.nombre}${v}`;
}

function fechaAR(iso) {
  const d = iso ? new Date(iso) : new Date();
  return d.toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

/** Texto del resumen para WhatsApp (negritas con *…*). `items` con el estado que devolvió el servidor;
 *  `links` (opcional) = links a las fotos del remito, para cuando el celular no puede adjuntarlas. */
export function resumenWhatsApp({ id, creado_at, quien, proveedor, items, fotos = 0, links = [] }) {
  const L = [];
  L.push(`*Ingreso de mercadería #${id}* · ${fechaAR(creado_at)}`);
  L.push(`Contó: ${quien}${proveedor ? ` · Proveedor: ${proveedor}` : ""}`);
  const ok = items.filter((i) => i.tipo === "existente" && i.estado === "cargado");
  const mal = items.filter((i) => i.tipo === "existente" && i.estado !== "cargado");
  const nuevos = items.filter((i) => i.tipo !== "existente");
  const u = (l) => l.reduce((s, i) => s + i.cantidad, 0);
  if (ok.length) {
    L.push("", `✅ *Cargado en Ecomm-App:* ${ok.length} ${ok.length === 1 ? "producto" : "productos"}, ${u(ok)} u.`);
    for (const i of ok) L.push(`• ${nombreLinea(i)} (${i.sku}): ${i.cantidad}`);
  }
  if (nuevos.length) {
    L.push("", `🆕 *Falta dar de alta en Ecomm-App:*`);
    for (const i of nuevos) {
      if (i.tipo === "variante_nueva") L.push(`• Color/medida nueva de ${i.nombre}${i.codigo_madre ? ` (${i.codigo_madre})` : ""}: ${i.variante || "?"} — ${i.cantidad} u.`);
      else L.push(`• Producto nuevo: ${i.nombre}${i.variante ? ` ${i.variante}` : ""}${i.sku ? ` (SKU etiqueta ${i.sku})` : ""} — ${i.cantidad} u.`);
    }
  }
  if (mal.length) {
    L.push("", `⚠️ *No se cargaron, revisar:*`);
    for (const i of mal) L.push(`• ${nombreLinea(i)} (${i.sku}): ${i.cantidad}${i.detalle ? ` — ${i.detalle}` : ""}`);
  }
  if (fotos || links.length) {
    L.push("", `📄 Remito: ${fotos || links.length} ${(fotos || links.length) === 1 ? "foto" : "fotos"}`);
    for (const l of links) L.push(l);
  }
  return L.join("\n");
}

// ─── Contar en simultáneo (17/12/2026) ───────────────────────────────────────
// Varias variantes en una pantalla (una caja con mix de colores, modelos o medidas). En grande va lo que distingue a
// cada una: la variante (el color) si no se repite entre las elegidas; si no hay variante o se repite, las palabras del
// nombre que no tiene ningún otro elegido (ej. 140X220 / 140X160) + la variante. Si no queda nada, el SKU. El SKU y el
// nombre del producto van siempre abajo, en chico.
const palabras = (s) => String(s ?? "").toUpperCase().split(/\s+/).filter(Boolean);
const varianteReal = (it) => {
  const v = String(it.variante ?? "").trim(), pv = palabras(v), pn = palabras(it.nombre);
  if (!v || v.toUpperCase() === "ÚNICA") return "";
  return pv.length > 1 && pv.every((w) => pn.includes(w)) ? "" : v; // «CORTINA BLACKOUT 220» = el nombre, no una variante
};
export function etiquetasMulti(items) {
  const vs = items.map(varianteReal);
  const listas = items.map((i) => palabras(i.nombre));
  const base = items.map((it, n) => {
    const v = vs[n];
    if (v && vs.filter((x) => x.toUpperCase() === v.toUpperCase()).length === 1) return v;
    const propias = listas[n].filter((w) => !palabras(v).includes(w) && listas.every((l, m) => m === n || !l.includes(w)));
    // Hasta 2 palabras: primero las que tienen números (medida, gramaje), después las del final (marca, modelo).
    const elegidas = new Set([...propias.filter((w) => /\d/.test(w)), ...propias.slice().reverse()].slice(0, 2));
    return [...propias.filter((w) => elegidas.has(w)), v].filter(Boolean).join(" ").trim();
  });
  return base.map((b, n) => (!b || base.filter((x) => x === b).length > 1 ? items[n].sku || b || "—" : b));
}

// Color de muestra si la etiqueta nombra uno conocido (si no, null y no se dibuja).
const COLORES = {
  BLANCO: "#f7f5ef", BLANCA: "#f7f5ef", NEGRO: "#222", NEGRA: "#222", GRIS: "#8d8f8c", GRAFITO: "#4a4d4f", PLATA: "#c4c7c9",
  BEIGE: "#d9c7a7", ARENA: "#d6c3a0", NATURAL: "#e5d8bf", CRUDO: "#ece3cf", HUESO: "#ece6d6", CREMA: "#f1e6c8", LINO: "#d8cdb6",
  VISON: "#a2907d", TOPO: "#8a7a6b", TAUPE: "#8a7a6b", CHOCOLATE: "#5a3a26", MARRON: "#6b4429", MADERA: "#9a6b43", CAMEL: "#b8875a",
  TERRACOTA: "#c0623f", MOSTAZA: "#c99a2e", AMARILLO: "#e8c43a", NARANJA: "#e07b35", ROJO: "#c33b32", BORDO: "#6e1f2b",
  ROSA: "#e7a5b4", ROSADO: "#e7a5b4", FUCSIA: "#c8377f", LILA: "#b49ad0", VIOLETA: "#7a55a8", CELESTE: "#9ccbe6",
  AZUL: "#2f5aa6", MARINO: "#1f2f55", PETROLEO: "#1f5560", TURQUESA: "#2fb3b0", VERDE: "#4f8a4a", OLIVA: "#7a7a3a", SALVIA: "#9caf91",
  DORADO: "#c9a447", CANELA: "#a8673a", MAIZ: "#e9cf7a", DURAZNO: "#f2b48c", LAGUNA: "#5fa6b8", JEAN: "#4a6a95",
  WHITE: "#f7f5ef", BLACK: "#222", GREY: "#8d8f8c", GRAY: "#8d8f8c", BLUE: "#2f5aa6", BROWN: "#6b4429", GREEN: "#4f8a4a",
  RED: "#c33b32", PINK: "#e7a5b4", PEACH: "#f2b48c", MAGENTA: "#c8377f",
};
const NO_COLOR = new Set(["BLACKOUT", "BLACKOUTS"]); // empiezan con BLACK pero no son el color
const sinAcentos = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "");
export function colorDe(texto) {
  for (const w of palabras(sinAcentos(String(texto ?? ""))).reverse()) {
    const limpio = w.replace(/[^A-Z]/g, "");
    if (NO_COLOR.has(limpio)) continue;
    if (COLORES[limpio]) return COLORES[limpio];
    const pegado = Object.keys(COLORES).find((k) => k.length >= 4 && limpio.startsWith(k)); // GRISCLARO, AZULMARINO
    if (pegado) return COLORES[pegado];
  }
  return null;
}
