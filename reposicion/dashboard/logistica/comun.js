// comun.js — lo que comparten las pantallas de Logística. El ingreso y los roles son los mismos del resto del sistema; el menú es propio.
import { sb, $, $$, esc, leerTodo, guard, salir } from '../proveedores/app.js';
import { navLogistica } from './menu.js';
import { datosDe, setAmbitos } from './logistica-lib.js';
export * from './logistica-lib.js';
export { datosDe };

export async function entrar(pantalla) {
  const perfil = await guard(['admin', 'dueno']);
  navLogistica(perfil, pantalla, { $, $$, esc, salir });
  const { data } = await sb.from('logistica_config').select('valor').eq('clave', 'ambitos_reparto').maybeSingle();
  setAmbitos(data?.valor);
  return perfil;
}

export const COLS_PAQUETE = 'id,canal,marca,orden,codigo,ambito,barrio,cp,zona_id,estado,intentos,reclamo_abierto,visto_at,creado_at,' +
  'logistica_tipos_envio(nombre),logistica_paquete_datos(comprador,telefono,dni,direccion,localidad,indicaciones,lat,lng,geo_fuente),' +
  'logistica_visitas(resultado,salida_id,logistica_salidas(fecha,estado,logistica_choferes(id,nombre)))';

export const paquetesPendientes = () => leerTodo('logistica_paquetes', COLS_PAQUETE, ['id'], (q) => q.in('estado', ['listo', 'asignado', 'en_reparto', 'fallido']));

async function una(consulta) {
  const { data, error } = await consulta;
  if (error) throw new Error(error.message);
  return data;
}
export const zonas = () => una(sb.from('logistica_zonas').select('*').order('nombre'));
export const choferes = () => una(sb.from('logistica_choferes').select('*').order('nombre').order('id'));
export const ultimaSync = async () => (await una(sb.from('logistica_sync_corridas').select('inicio,fin,ok,resumen').not('fin', 'is', null).order('id', { ascending: false }).limit(1)))[0] || null;
export const rpc = (nombre, args) => una(sb.rpc(nombre, args));
export const hacer = una;

/** Llama una función del servidor y devuelve su respuesta; los errores llegan con el texto que mandó la función. */
export async function funcion(nombre, body) {
  const { data, error } = await sb.functions.invoke(nombre, { body });
  if (!error) return data;
  let texto = error.message;
  try { texto = (await error.context.json()).error || texto; } catch { /* sin detalle */ }
  throw new Error(texto);
}

/** Aviso arriba de la pantalla. */
export function avisar(texto, malo = false) {
  let el = document.getElementById('lg-aviso');
  if (!el) { el = document.createElement('div'); el.id = 'lg-aviso'; el.setAttribute('role', 'status'); document.body.append(el); }
  el.className = malo ? 'malo' : '';
  el.innerHTML = esc(texto);
  el.hidden = false;
  clearTimeout(el._t);
  el._t = setTimeout(() => (el.hidden = true), malo ? 9000 : 4000);
}

export const fallo = (e) => { console.error(e); avisar(e.message || String(e), true); };
