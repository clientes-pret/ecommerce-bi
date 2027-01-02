// reposicion/dashboard/revendedores/oc-pdf.js — PDF de la orden de compra (de una semana o de un mes) de un revendedor («Mi cuenta»).
// Carga jsPDF y el logo recién al descargar (la página no los necesita para mostrarse).

const JSPDF = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
const LOGO = new URL('../assets/logo-black-base64.js', import.meta.url).href;

function cargarScript(src) {
  return new Promise((ok, mal) => {
    if (document.querySelector(`script[src="${src}"]`)) return ok();
    const s = document.createElement('script');
    s.src = src; s.onload = () => ok(); s.onerror = () => mal(new Error('No se pudo cargar el generador de PDF. Revisá la conexión.'));
    document.head.appendChild(s);
  });
}

const pesos = (n) => '$ ' + new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 }).format(Math.round(n));
const dma = (iso) => { const [a, m, d] = iso.slice(0, 10).split('-'); return `${d}/${m}/${a}`; };

/** `oc` = lineasOC(...) de cuenta-lib.js; `desde`/`hasta` = primer y último día (YYYY-MM-DD). `mes` («Diciembre 2026») = orden mensual. */
export async function descargarOC({ revendedor, desde, hasta, oc, mes = null }) {
  await cargarScript(JSPDF);
  await cargarScript(LOGO);
  // eslint-disable-next-line no-undef
  const logo = typeof LOGO_PDF_BASE64 !== 'undefined' ? LOGO_PDF_BASE64 : null;
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF();
  const X0 = 14, X1 = 196;
  const col = { sku: X0, prod: 58, cant: 140, precio: 166, sub: X1 };

  if (logo) doc.addImage(logo, 'PNG', X0, 10, 50, 8.63);
  doc.setFontSize(16); doc.setFont(undefined, 'bold');
  doc.text(mes ? `OC ${mes}` : 'Orden de compra', X1, 16, { align: 'right' });
  doc.setFontSize(10); doc.setFont(undefined, 'normal');
  doc.text(`${mes ? 'Del' : 'Semana del'} ${dma(desde)} al ${dma(hasta)}`, X1, 22, { align: 'right' });

  doc.setFontSize(10);
  doc.setFont(undefined, 'bold'); doc.text('Proveedor:', X0, 32); doc.setFont(undefined, 'normal'); doc.text('Pret a Home', X0 + 22, 32);
  doc.setFont(undefined, 'bold'); doc.text('Comprador:', X0, 38); doc.setFont(undefined, 'normal'); doc.text(String(revendedor || ''), X0 + 22, 38);
  doc.text(`Emitida: ${new Date().toLocaleDateString('es-AR')}`, X1, 32, { align: 'right' });
  doc.setFontSize(8.5); doc.setTextColor(110);
  doc.text(`Productos de las ventas confirmadas ${mes ? 'del mes' : 'de esa semana'}, a precio mayorista. Precios con IVA incluido.`, X0, 45);
  doc.setTextColor(0);

  const encabezado = (y) => {
    doc.setFillColor(242, 241, 236); doc.rect(X0, y - 5, X1 - X0, 8, 'F');
    doc.setFontSize(9.5); doc.setFont(undefined, 'bold');
    doc.text('SKU', col.sku + 1, y); doc.text('Producto', col.prod, y);
    doc.text('Cant.', col.cant, y, { align: 'right' }); doc.text('Precio unit.', col.precio, y, { align: 'right' }); doc.text('Subtotal', col.sub - 1, y, { align: 'right' });
    doc.setFont(undefined, 'normal');
    return y + 8;
  };

  let y = encabezado(54);
  const fila = (l, sinPrecio = false) => {
    // El SKU se achica (hasta 6 pt) para entrar entero en un renglón; solo si ni así entra se parte.
    let tamSku = 8;
    doc.setFontSize(tamSku);
    while (tamSku > 6 && doc.getTextWidth(String(l.sku || '')) > col.prod - col.sku - 4) doc.setFontSize(tamSku -= 0.5);
    const sku = doc.splitTextToSize(String(l.sku || ''), col.prod - col.sku - 4).slice(0, 2);
    doc.setFontSize(9);
    const prod = doc.splitTextToSize(String(l.producto || ''), col.cant - 14 - col.prod).slice(0, 3);
    const alto = Math.max(sku.length, prod.length) * 4.2;
    if (y + alto > 270) { doc.addPage(); y = encabezado(20); }
    doc.setFontSize(tamSku); doc.text(sku, col.sku + 1, y);
    doc.setFontSize(9); doc.text(prod, col.prod, y);
    doc.text(String(l.cantidad), col.cant, y, { align: 'right' });
    doc.text(sinPrecio ? 'a definir' : pesos(l.precio), col.precio, y, { align: 'right' });
    doc.text(sinPrecio ? '—' : pesos(l.subtotal), col.sub - 1, y, { align: 'right' });
    y += alto + 1.5;
    doc.setDrawColor(225); doc.line(X0, y - 4, X1, y - 4);
  };
  for (const l of oc.lineas) fila(l);
  for (const l of oc.sinPrecio) fila(l, true);

  if (y + 22 > 280) { doc.addPage(); y = 24; }
  y += 3;
  doc.setDrawColor(0); doc.setLineWidth(0.4); doc.line(col.cant - 30, y - 4, X1, y - 4); doc.setLineWidth(0.2);
  doc.setFontSize(10); doc.text(`Unidades: ${oc.unidades}`, col.cant - 30, y + 2);
  doc.setFontSize(12); doc.setFont(undefined, 'bold');
  doc.text('Total', col.precio, y + 2, { align: 'right' }); doc.text(pesos(oc.total), col.sub - 1, y + 2, { align: 'right' });
  doc.setFont(undefined, 'normal');
  doc.setFontSize(8.5); doc.setTextColor(110); doc.text('IVA incluido', col.sub - 1, y + 7, { align: 'right' }); doc.setTextColor(0);
  if (oc.sinPrecio.length) {
    doc.setFontSize(8.5); doc.setTextColor(150, 80, 0);
    doc.text(`${oc.sinPrecio.length === 1 ? 'Un producto no tiene' : `${oc.sinPrecio.length} productos no tienen`} precio mayorista todavía: no ${oc.sinPrecio.length === 1 ? 'suma' : 'suman'} al total.`, X0, y + 10);
    doc.setTextColor(0);
  }
  const paginas = doc.getNumberOfPages();
  for (let i = 1; i <= paginas; i++) { doc.setPage(i); doc.setFontSize(8); doc.setTextColor(140); doc.text(`Página ${i} de ${paginas}`, X1, 290, { align: 'right' }); doc.setTextColor(0); }
  const quien = String(revendedor || '').replace(/[^\w-]+/g, '');
  const nombre = (mes ? `OC ${mes} ${quien}.pdf` : `OC ${quien} ${desde}.pdf`).replace(/\s+/g, ' ');
  doc.save(nombre);
}
