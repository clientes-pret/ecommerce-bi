// camara.js — lector de etiquetas a pantalla completa, con la opción de escribir el número de venta.
const $ = (id) => document.getElementById(id);
const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
let stream = null, reloj = null, detector = null, leyendo = false, alLeer = null, ultimo = { texto: '', at: 0 };

export function mensaje(texto, tipo = '') { const m = $('camMsg'); m.textContent = texto; m.className = `cam-msg ${tipo}`; }
export function cerrar() {
  clearInterval(reloj); reloj = null; alLeer = null;
  if (stream) { for (const t of stream.getTracks()) t.stop(); stream = null; }
  $('camara').hidden = true;
}

/** Abre la cámara. `handler(texto)` se llama por cada etiqueta distinta; la cámara sigue abierta hasta cerrar(). */
export async function abrir(titulo, handler, alCerrar) {
  alLeer = handler; ultimo = { texto: '', at: 0 };
  $('camTitulo').textContent = titulo;
  $('camNumero').value = '';
  $('aviso').hidden = true; // un aviso viejo taparía el campo para escribir
  $('camara').hidden = false;
  mensaje('Apuntá al código de la etiqueta.');
  $('camCerrar').onclick = () => { cerrar(); alCerrar?.(); };
  $('camManual').onsubmit = (e) => { e.preventDefault(); const v = $('camNumero').value.trim(); if (v && alLeer) { alLeer(v); $('camNumero').value = ''; } };
  try {
    const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false });
    if (alLeer !== handler) { for (const t of s.getTracks()) t.stop(); return; } // se cerró mientras pedía permiso
    stream = s;
    const v = $('video'); v.srcObject = s; await v.play();
    if ('BarcodeDetector' in window) { try { detector = new BarcodeDetector({ formats: ['qr_code'] }); } catch { detector = null; } }
    reloj = setInterval(cuadro, 200);
  } catch {
    mensaje('No pude abrir la cámara. Dale permiso o escribí el número de venta.', 'mal');
  }
}

async function cuadro() {
  const v = $('video');
  if (leyendo || !v.videoWidth || !alLeer) return;
  leyendo = true;
  try {
    let texto = null;
    if (detector) texto = (await detector.detect(v))[0]?.rawValue || null;
    else if (window.jsQR) {
      const lado = Math.min(v.videoWidth, v.videoHeight) * 0.8, escala = Math.min(1, 640 / lado);
      canvas.width = canvas.height = Math.round(lado * escala);
      ctx.drawImage(v, (v.videoWidth - lado) / 2, (v.videoHeight - lado) / 2, lado, lado, 0, 0, canvas.width, canvas.height);
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      texto = window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' })?.data || null;
    }
    // La misma etiqueta quieta frente a la cámara se lee una sola vez.
    if (texto && alLeer && !(texto === ultimo.texto && Date.now() - ultimo.at < 3000)) { ultimo = { texto, at: Date.now() }; alLeer(texto); }
    else if (texto === ultimo.texto) ultimo.at = Date.now();
  } catch { /* cuadro ilegible: se prueba con el siguiente */ } finally { leyendo = false; }
}
