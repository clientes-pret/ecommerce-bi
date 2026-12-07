// reposicion/dashboard/revendedores/permiso.js — permiso extra "ver las ventas de revendedores" (solo lectura), que se
// suma al rol. Acá solo sirve para mostrar el botón o llevar a la pantalla: quien decide es la función rev-ventas.
export async function veVentasRevendedores(sb) {
  const { data } = await sb.auth.getUser(); // al servidor: la sesión guardada puede tener el permiso viejo
  const permisos = data?.user?.app_metadata?.permisos;
  return Array.isArray(permisos) && permisos.includes('rev_ventas');
}

// Panel extra "Administra Revendedores": entra como un administrador. Quien decide es la base y rev-publicar.
export async function administraRevendedores(sb) {
  const { data } = await sb.auth.getUser();
  const permisos = data?.user?.app_metadata?.permisos;
  return Array.isArray(permisos) && permisos.includes('panel_revendedores');
}
