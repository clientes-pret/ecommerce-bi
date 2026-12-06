-- Desvincular una publicación de un revendedor (4/12/2026, pedido del usuario).
-- Una publicación desvinculada queda con sku nulo y vinculo = 'manual': la vinculación automática no la pisa, rev-sync
-- no le manda stock y rev-ordenes no registra sus ventas. No se borra la fila (si se borrara, se volvería a vincular sola).
-- Lo puede hacer el revendedor con las suyas y el administrador con cualquiera. No escribe nada en Mercado Libre.

create or replace function public.rev_desvincular_publicacion(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  if public.rev_mi_id() is null and public.rev_es_admin() is not true then raise exception 'Sin permiso.'; end if;
  update public.rev_publicaciones
     set sku = null, vinculo = 'manual', ultima_cantidad_enviada = null, ultimo_envio_at = null, actualizado_at = now()
   where id = p_id and (public.rev_es_admin() is true or revendedor_id = public.rev_mi_id());
  if not found then raise exception 'No encontré esa publicación.'; end if;
end $$;
revoke all on function public.rev_desvincular_publicacion(bigint) from public, anon;
grant execute on function public.rev_desvincular_publicacion(bigint) to authenticated;

-- Volver a vincular: ahora también el administrador (para deshacer una desvinculación).
create or replace function public.rev_vincular_publicacion(p_id bigint, p_sku text) returns void
language plpgsql security definer set search_path = public as $$
declare v_sku text := nullif(trim(p_sku), '');
begin
  if public.rev_mi_id() is null and public.rev_es_admin() is not true then raise exception 'Sin permiso.'; end if;
  if v_sku is null or not exists (select 1 from public.rev_catalogo c where c.sku = v_sku and c.habilitado) then
    raise exception 'Ese SKU no está en el catálogo habilitado.';
  end if;
  update public.rev_publicaciones set sku = v_sku, vinculo = 'manual', actualizado_at = now()
   where id = p_id and (public.rev_es_admin() is true or revendedor_id = public.rev_mi_id());
  if not found then raise exception 'No encontré esa publicación.'; end if;
end $$;
