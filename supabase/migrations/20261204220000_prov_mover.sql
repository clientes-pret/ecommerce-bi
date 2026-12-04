-- Pasar productos de un proveedor a otro en un solo paso (4/12/2026): lo pedido sin entregar cambia de proveedor
-- (con prov_cambiar_proveedor, la misma regla de siempre) y, si se pide, la necesidad futura también: se le cambia
-- el proveedor asignado al producto. Sirve además para productos que todavía no tienen ningún pedido.

create or replace function prov_mover(p_origen text, p_destino text, p_skus text[], p_asignar boolean default true)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_destino text := trim(p_destino); v_ped record; v_ocs bigint[] := '{}'; v_asignados integer := 0;
begin
  if auth.uid() is not null then perform prov_permiso(); end if;
  if coalesce(v_destino, '') = '' then raise exception 'Falta el proveedor nuevo'; end if;
  if v_destino = p_origen then raise exception 'Elegí un proveedor distinto'; end if;
  if coalesce(cardinality(p_skus), 0) = 0 then raise exception 'No hay productos para pasar'; end if;

  -- De la OC más vieja a la más nueva: así en el proveedor nuevo queda vigente la más nueva.
  for v_ped in
    select p.id, array_agg(distinct i.sku) as skus
      from repo_pedidos p join repo_pedido_items i on i.pedido_id = p.id
     where p.proveedor = p_origen and i.sku = any (p_skus) and not i.recibido_completo
       and p.estado in ('enviado', 'recibido_parcial') and p.cancelado_at is null
     group by p.id
     order by coalesce(p.vigente_desde, p.creado_at), p.id
  loop
    v_ocs := v_ocs || prov_cambiar_proveedor(v_ped.id, v_destino, v_ped.skus);
  end loop;

  if coalesce(p_asignar, true) then
    update repo_productos set proveedor_manual = v_destino, updated_at = now() where sku = any (p_skus);
    get diagnostics v_asignados = row_count;
  end if;
  if cardinality(v_ocs) = 0 and v_asignados = 0 then raise exception 'No había nada para pasar'; end if;

  return jsonb_build_object('ocs', coalesce((select jsonb_agg(distinct o) from unnest(v_ocs) o), '[]'::jsonb), 'asignados', v_asignados);
end $$;

revoke all on function prov_mover(text, text, text[], boolean) from public, anon;
grant execute on function prov_mover(text, text, text[], boolean) to authenticated, service_role;
