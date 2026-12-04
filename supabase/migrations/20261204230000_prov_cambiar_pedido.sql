-- Cambiar de proveedor desde Pedidos hechos y desde la orden de compra, con la misma opción que en Faltante:
-- "de ahora en adelante, pedírselo al proveedor nuevo" (4/12/2026). El pase del pedido lo sigue haciendo
-- prov_cambiar_proveedor; acá se le suma cambiar el proveedor asignado de los productos que se pasaron.

create or replace function prov_cambiar_pedido(p_pedido_id bigint, p_proveedor text, p_skus text[] default null, p_asignar boolean default true)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_skus text[]; v_nuevo bigint;
begin
  if auth.uid() is not null then perform prov_permiso(); end if;
  -- Los productos pendientes se anotan antes de pasarlos: después las líneas viejas ya figuran cerradas.
  select array_agg(distinct sku) into v_skus from repo_pedido_items
   where pedido_id = p_pedido_id and not recibido_completo and (p_skus is null or sku = any (p_skus));
  v_nuevo := prov_cambiar_proveedor(p_pedido_id, p_proveedor, p_skus);
  if coalesce(p_asignar, true) then
    update repo_productos set proveedor_manual = trim(p_proveedor), updated_at = now() where sku = any (v_skus);
  end if;
  return v_nuevo;
end $$;

revoke all on function prov_cambiar_pedido(bigint, text, text[], boolean) from public, anon;
grant execute on function prov_cambiar_pedido(bigint, text, text[], boolean) to authenticated, service_role;
