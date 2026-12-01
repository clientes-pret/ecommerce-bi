// Publicación en tanda: revisar varios kits en una sola lista y publicarlos uno atrás de otro.
// Cada kit pasa por la misma función y las mismas protecciones que al publicarlo solo. Si Mercado Libre rechaza uno
// (o no se sabe qué pasó), la tanda se frena; un problema propio de ese kit (cambió un precio) no frena el resto.
import { $, $$, esc } from '../proveedores/app.js';

export const MAX_TANDA = 10;
const A_LA_VEZ = 3; // lecturas simultáneas al revisar
const FOTO_MAX = 10 * 1024 * 1024;

// ctx: { dlg, kits, api, producto, plata, ganancia, minimo(kit, precio), publicado(kit), releer(id), ocupado(si), alTerminar() }
export function ventanaTanda(ctx) {
  const { dlg, kits, api, producto, plata } = ctx;
  dlg.innerHTML = `<form class="cuerpo" novalidate>
    <h2 id="dlgTit" style="margin:0">Publicar en tanda</h2>
    <p class="small muted" style="margin:0">Se crea una publicación nueva por cada kit en la cuenta de Pret a Home. Los productos de un kit no se pueden cambiar después.</p>
    ${kits.map((k) => `<section class="kt-fila" data-id="${k.id}"><h3>${esc(k.titulo)}</h3><p class="muted small"><span class="spin"></span> Leyendo precios de hoy en Mercado Libre…</p></section>`).join('')}
    <div class="kt-tanda-pie"><div class="kt-aviso" data-resumen role="status" hidden></div>
      <div class="row wrapRow" style="justify-content:flex-end">
        <button type="button" class="btn" data-cerrar>Cancelar</button>
        <button type="button" class="btn" data-frenar hidden>Frenar después de este</button>
        <button type="submit" class="btn primary" data-ok disabled>Leyendo precios…</button></div></div></form>`;
  dlg.showModal();
  const caja = dlg.firstElementChild;
  const ok = $('[data-ok]', caja), resumen = $('[data-resumen]', caja);
  const revisados = new Map(); // id → respuesta de "revisar" de los kits que pueden publicarse
  let leyendo = true, terminado = false, frenarPedido = false;
  $('[data-cerrar]', caja).onclick = () => dlg.close();

  const fila = (id) => $(`.kt-fila[data-id="${id}"]`, caja);
  const incluidos = () => kits.filter((k) => revisados.has(k.id) && $('[data-incluir]', fila(k.id)).checked);
  const boton = () => {
    if (leyendo || terminado) return;
    const n = incluidos().length;
    ok.disabled = !n;
    ok.textContent = n === 1 ? 'Publicar 1 kit' : `Publicar ${n} kits`;
  };

  function mostrar(k, r) {
    const el = fila(k.id);
    if (r.problemas.length) {
      el.classList.add('fuera');
      el.innerHTML = `<h3>${esc(k.titulo)}</h3><div class="kt-aviso malo">Queda afuera: ${r.problemas.map(esc).join(' ')}</div>`;
      return;
    }
    revisados.set(k.id, r);
    const g = ctx.ganancia(k), cambio = Math.abs(r.precio_kit - k.precio_kit) > 1;
    el.innerHTML = `<label class="kt-incluir"><input type="checkbox" data-incluir checked> Incluir en la tanda</label>
      ${g != null && g < 0 ? '<div><span class="chip bad">Pierde plata</span></div>' : ''}
      ${r.componentes.map(producto).join('')}
      ${cambio ? `<div class="kt-aviso">Los precios cambiaron desde la propuesta (era ${plata(k.precio_kit)}).</div>` : ''}
      <div><label for="t${k.id}">Nombre en Mercado Libre</label><input id="t${k.id}" data-titulo maxlength="60" value="${esc(k.titulo)}"></div>
      <div><label for="p${k.id}">Precio del kit</label><input id="p${k.id}" data-precio type="number" min="1" step="1" value="${r.precio_kit}"><div class="small muted" data-desc></div><div class="small" data-minimo role="status"></div></div>
      <div><label for="f${k.id}">Imagen (opcional)</label><input id="f${k.id}" data-imagen type="file" accept="image/jpeg,image/png"><img class="kt-vista" data-vista alt="Vista previa de la imagen" hidden></div>
      <div data-estado role="status"></div>`;
    const desc = () => {
      const p = Number($('[data-precio]', el).value);
      $('[data-desc]', el).textContent = p > 0 ? `${Math.round((1 - p / r.suma_hoy) * 1000) / 10}% menos que ${plata(r.suma_hoy)} por separado` : '';
      const m = ctx.minimo(k, p);
      $('[data-minimo]', el).textContent = m.texto;
      $('[data-minimo]', el).className = `small ${m.pierde ? 'bad-t' : 'muted'}`;
    };
    $('[data-precio]', el).oninput = desc; desc();
    $('[data-incluir]', el).onchange = () => { el.classList.toggle('fuera', !$('[data-incluir]', el).checked); boton(); };
    $('[data-imagen]', el).onchange = () => {
      const a = $('[data-imagen]', el).files[0], img = $('[data-vista]', el);
      img.hidden = !a; if (a) img.src = URL.createObjectURL(a);
    };
  }

  (async () => {
    const cola = [...kits];
    await Promise.all(Array.from({ length: A_LA_VEZ }, async () => {
      for (let k = cola.shift(); k && caja.isConnected && dlg.open; k = cola.shift()) {
        try { mostrar(k, await api({ accion: 'revisar', id: k.id })); } catch (e) {
          fila(k.id).classList.add('fuera');
          fila(k.id).innerHTML = `<h3>${esc(k.titulo)}</h3><div class="kt-aviso malo">Queda afuera: ${esc(e.message)}</div>`;
        }
      }
    }));
    leyendo = false;
    boton();
  })();

  const estado = (id, html) => { $('[data-estado]', fila(id)).innerHTML = html; };
  const error = (texto) => `<div class="kt-aviso malo">${esc(texto)}</div>`;

  function datos(k) {
    const el = fila(k.id), r = revisados.get(k.id);
    const titulo = $('[data-titulo]', el).value.replace(/\s+/g, ' ').trim(), precio = Number($('[data-precio]', el).value), foto = $('[data-imagen]', el).files[0];
    const falla = titulo.length < 5 || titulo.length > 60 ? 'El nombre tiene que tener entre 5 y 60 letras.'
      : !(precio > 0) || precio > r.suma_hoy ? 'El precio tiene que ser mayor a cero y no superar la suma de los productos.'
      : foto && !['image/jpeg', 'image/png'].includes(foto.type) ? 'La imagen tiene que ser JPG o PNG.'
      : foto && foto.size > FOTO_MAX ? 'La imagen tiene que pesar menos de 10 MB.' : null;
    return { falla, foto, pedido: { accion: 'publicar', id: k.id, titulo, precio, suma_revisada: r.suma_hoy } };
  }

  caja.onsubmit = async (ev) => {
    ev.preventDefault();
    if (leyendo || terminado) return;
    const tanda = incluidos().map((k) => ({ k, ...datos(k) }));
    tanda.forEach((x) => estado(x.k.id, x.falla ? error(x.falla) : ''));
    const mala = tanda.find((x) => x.falla);
    if (mala) { fila(mala.k.id).scrollIntoView({ block: 'center' }); return; }
    if (!tanda.length) return;

    terminado = true;
    ctx.ocupado(true);
    $$('input, [data-ok], [data-cerrar]', caja).forEach((x) => (x.disabled = true));
    const frenar = $('[data-frenar]', caja);
    frenar.hidden = tanda.length < 2;
    frenar.onclick = () => { frenarPedido = true; frenar.disabled = true; frenar.textContent = 'Se frena al terminar este'; };
    tanda.forEach((x) => estado(x.k.id, '<span class="chip">En espera</span>'));

    let bien = 0, mal = 0, motivo = null, i = 0;
    for (; i < tanda.length && !motivo; i++) {
      const { k, pedido, foto } = tanda[i];
      ok.textContent = `Publicando ${i + 1} de ${tanda.length}…`;
      estado(k.id, '<span class="spin"></span> Publicando…');
      fila(k.id).scrollIntoView({ block: 'nearest' });
      try {
        const j = await api(pedido, foto);
        bien++;
        ctx.publicado(j.kit);
        estado(k.id, `<span class="chip ok">Publicado</span> ${j.kit.permalink ? `<a href="${esc(j.kit.permalink)}" target="_blank" rel="noopener">Ver en Mercado Libre ↗</a>` : ''}${j.avisos.map((a) => `<div class="kt-aviso">${esc(a)}</div>`).join('')}`);
        if (!j.kit.ml_item_id) motivo = 'Mercado Libre no devolvió el número de publicación: revisalo antes de seguir.';
      } catch (e) {
        mal++;
        estado(k.id, error(e.message));
        if (e.frenar) motivo = 'La tanda se frenó para no repetir el error en los demás.';
        await ctx.releer(k.id).catch(() => {});
      }
      if (!motivo && frenarPedido && i < tanda.length - 1) motivo = 'Frenaste la tanda.';
    }
    const sin = tanda.slice(i);
    sin.forEach((x) => estado(x.k.id, '<span class="chip warn">No se intentó</span>'));

    resumen.hidden = false;
    resumen.textContent = [`${bien} ${bien === 1 ? 'publicado' : 'publicados'}`, mal ? `${mal} con error` : '', sin.length ? `${sin.length} sin intentar` : ''].filter(Boolean).join(' · ') + (motivo ? `. ${motivo}` : '.');
    frenar.hidden = true; ok.hidden = true;
    const cerrar = $('[data-cerrar]', caja);
    cerrar.disabled = false; cerrar.textContent = 'Cerrar';
    ctx.ocupado(false);
    ctx.alTerminar();
  };
}
