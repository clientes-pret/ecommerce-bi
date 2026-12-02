// "Entrar con Google" de las pantallas de ingreso (panel y revendedores). Convive con el ingreso con contraseña.
// El botón aparece solo si Google está activado en Supabase, así que se puede publicar antes de configurarlo.
// Quién entra no lo decide esto: cada pantalla sigue revisando el rol (o la cuenta de revendedor) del usuario.
import { sb, SUPABASE_URL, SUPABASE_ANON_KEY } from './app.js';

const VOLVER = 'ph_google_volver';

// Error con el que Supabase devuelve a la página cuando el ingreso con Google no se completó (viene en ?… o en #…).
// Se lee al cargar el módulo; devuelve el texto para mostrar, o '' si no hubo ingreso con Google fallido.
const llegada = [new URLSearchParams(location.search), new URLSearchParams(location.hash.slice(1))];
const dato = (k) => llegada.map((p) => p.get(k)).find(Boolean) || '';
export function textoError({ error, codigo, detalle }) {
  if (!error) return '';
  if (/signup/i.test(codigo) || /signups? not allowed/i.test(detalle)) return 'Esa cuenta de Google no está autorizada. Pedí que la den de alta o entrá con tu contraseña.';
  if (error === 'access_denied' && !codigo) return 'No se completó el ingreso con Google.';
  return 'No se pudo entrar con Google. Probá de nuevo o entrá con tu contraseña.';
}

function tomarVolver() {
  try { const v = sessionStorage.getItem(VOLVER); sessionStorage.removeItem(VOLVER); return v; } catch { return null; }
}

async function googleActivado() {
  try {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/settings`, { headers: { apikey: SUPABASE_ANON_KEY } });
    return r.ok && (await r.json()).external?.google === true;
  } catch { return false; }
}

// `form`: el formulario de ingreso. `err`: dónde mostrar errores. `volver`: pantalla a la que volver después.
// Devuelve la pantalla que se había pedido antes de ir a Google (o null).
export function ingresoGoogle({ form, err, volver = null }) {
  const guardado = tomarVolver();
  if (llegada.some((p) => p.get('error')) && guardado !== null) {
    err.textContent = textoError({ error: dato('error'), codigo: dato('error_code'), detalle: dato('error_description') });
    history.replaceState(null, '', location.pathname);
  }
  googleActivado().then((si) => {
    if (!si) return;
    const caja = document.createElement('div');
    caja.innerHTML = '<button type="button" class="btn big" style="margin-top:4px">' +
      '<svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.2C12.4 13.7 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M47 24.6c0-1.6-.1-3.1-.4-4.6H24v9.1h12.9c-.6 3-2.3 5.5-4.8 7.2l7.7 6C44.3 38.1 47 31.9 47 24.6z"/><path fill="#FBBC05" d="M10.5 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.2C1 16.4 0 20.1 0 24s1 7.6 2.6 10.8l7.9-6.2z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.7-6c-2.1 1.4-4.9 2.3-8.2 2.3-6.3 0-11.6-4.2-13.5-10l-7.9 6.2C6.5 42.6 14.6 48 24 48z"/></svg>' +
      'Entrar con Google</button><p class="muted small" style="text-align:center;margin:12px 0 0">o con tu contraseña</p>';
    form.prepend(caja);
    caja.querySelector('button').onclick = async (e) => {
      e.target.closest('button').disabled = true;
      err.textContent = '';
      try { sessionStorage.setItem(VOLVER, volver || ''); } catch { /* sin almacenamiento: entra a la portada */ }
      const { error } = await sb.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: location.origin + location.pathname, queryParams: { prompt: 'select_account' } },
      });
      if (error) { err.textContent = 'No se pudo abrir Google: ' + error.message; e.target.closest('button').disabled = false; }
    };
  });
  return guardado || null;
}
