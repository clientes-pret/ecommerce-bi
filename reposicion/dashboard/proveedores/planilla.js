// Estado de la sincronización con la planilla de cuenta corriente, para Cuenta corriente.
// Los datos los escribe reposicion/cc_planilla_sync.py en cc_planilla_corridas.
import { sb, esc, peso, fecha, fechaHora } from './app.js';

const HORAS_SIN_NOVEDAD = 14; // entre las 19 y las 7 pasan 12 horas
const BIEN = ['ok', 'sin_cambios'];

export async function estadoPlanilla(ahora = Date.now()) {
  const { data, error } = await sb.from('cc_planilla_corridas').select('*').in('estado', [...BIEN, 'frenada', 'error']).order('id', { ascending: false }).limit(30);
  if (error || !data?.length) return ''; // todavía no hay sincronización: la pantalla queda como estaba
  const ultima = data[0], bien = data.find((c) => BIEN.includes(c.estado));
  const vieja = bien && ahora - new Date(bien.creado_at).getTime() > HORAS_SIN_NOVEDAD * 3600e3;
  const desde = bien ? `Lo que ves es de la actualización del ${fechaHora(bien.creado_at)}.` : 'Todavía no hubo ninguna actualización completa.';
  let html = '';
  if (!BIEN.includes(ultima.estado)) {
    html += `<div class="card" style="border-color:var(--warn);background:var(--warn-bg)"><b class="warn-t">La planilla de proveedores no se pudo actualizar (${fechaHora(ultima.creado_at)})</b>
      <div class="small" style="margin-top:4px">${esc(ultima.mensaje || '')} ${desde}</div></div>`;
  } else if (vieja) {
    html += `<div class="card" style="border-color:var(--warn);background:var(--warn-bg)"><b class="warn-t">La planilla de proveedores está sin actualizar</b>
      <div class="small" style="margin-top:4px">${desde} Debería actualizarse a las 7, 12, 15 y 19 hs.</div></div>`;
  } else {
    html += `<p class="muted small" style="margin:0 0 12px">Planilla de proveedores actualizada el ${fechaHora(ultima.creado_at)} · se actualiza a las 7, 12, 15 y 19 hs.</p>`;
  }
  const avisos = ultima.avisos || [];
  if (avisos.length) {
    html += `<details class="card"><summary style="cursor:pointer"><b>${avisos.length} ${avisos.length === 1 ? 'fila' : 'filas'} de la planilla para revisar</b></summary>
      <div class="scroll"><table style="min-width:640px"><thead><tr><th scope="col">Fila</th><th scope="col">Fecha</th><th scope="col">Proveedor</th><th scope="col">Detalle</th><th scope="col" class="r">Importe</th><th scope="col">Qué pasa</th></tr></thead><tbody>
      ${avisos.map((a) => `<tr><td class="num muted">${a.fila ?? ''}</td><td>${a.fecha ? fecha(a.fecha) : '—'}</td><td>${esc(a.proveedor || '—')}</td><td>${esc(a.detalle || '')}</td><td class="r num">${peso(a.importe)}</td><td class="small">${esc(a.motivo)}</td></tr>`).join('')}
      </tbody></table></div></details>`;
  }
  return html;
}
