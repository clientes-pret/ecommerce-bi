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
