// Sistemas de la plataforma: qué ve cada persona. Dueño y administrador ven todo; el resto, solo lo que tiene tildado
// en Usuarios y accesos (cc_perfiles.sistemas). Acá solo se decide qué mostrar: quien bloquea es la base y las funciones.
// Mismas claves en supabase/functions/usuarios-api/logic.ts y en la migración 20261207180000_acceso_por_sistema.sql.

export const SISTEMAS = [
  ['reposicion', 'Reposición'],
  ['gestion', 'Gestión (finanzas)'],
  ['logistica', 'Logística'],
  ['marketing', 'Marketing'],
  ['operaciones', 'Operaciones'],
  ['mercadolibre', 'Mercado Libre'],
  ['recepcion', 'Recepción de mercadería'],
  ['kits', 'Generador de Publicaciones ML'],
  ['revendedores', 'Revendedores'],
  // Solo «Todas las ventas» de Admin. revendedores (16/12/2026, pedido del usuario para clientes@): sin Dashboard,
  // publicaciones ni configuración, y sin los botones de stock. Lo controla rev-publicar (quienLlama).
  ['revendedores_ventas', 'Revendedores: solo ventas'],
  ['fabricacion', 'Fabricación'],
  // Contar lo que llega al depósito y sumarlo al stock de Ecomm-App (ingreso/, 17/12/2026). Distinto de «Recepción».
  ['ingreso', 'Ingreso de mercadería'],
];

export const esTotal = (p) => p?.rol === 'dueno' || p?.rol === 'admin';
export const puede = (p, sistema) => !!p && (esTotal(p) || (!!sistema && !!p.sistemas?.includes(sistema)));

// Páginas de proveedores/ que son de Reposición; las demás de esa carpeta son de Gestión.
const DE_REPOSICION = ['pendientes', 'fechas', 'confirmar', 'llegadas', 'ingresos', 'stock'];

// Sistema al que pertenece una página (por su ruta). null = solo dueño y administradores.
export function sistemaDePagina(ruta) {
  const partes = ruta.split('/').filter(Boolean);
  const pagina = (partes.pop() || '').replace(/\.html$/, ''), carpeta = partes.pop();
  if (carpeta === 'kits' || carpeta === 'logistica' || carpeta === 'marketing' || carpeta === 'revendedores' || carpeta === 'fabricacion' || carpeta === 'ingreso') return carpeta;
  if (carpeta === 'operaciones') return pagina === 'mercadolibre' ? 'mercadolibre' : 'operaciones';
  if (carpeta !== 'proveedores' || pagina === 'usuarios') return null;
  if (pagina === 'recibir') return 'recepcion';
  return DE_REPOSICION.includes(pagina) ? 'reposicion' : 'gestion';
}
