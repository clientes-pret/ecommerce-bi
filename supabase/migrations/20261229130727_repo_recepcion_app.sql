-- Reposición → «Recepción de mercadería» (29/12/2026): lo que se carga en la app Ingreso de mercadería, con las líneas
-- de pedido que hacen falta para compararlo. Solo lee. La comparación (alertas) la hace el navegador en
-- proveedores/recepcion-calc.js (con pruebas).
--   cierra = desde cuándo la línea dejó de estar pendiente (recibida, reemplazada por otro pedido, pasada a otro
--   proveedor o cancelada): un ingreso se compara con lo que estaba pedido ESE día, no con lo de hoy.
create or replace function public.repo_recepcion_app()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  if not public.tiene_sistema('reposicion') then raise exception 'Sin permiso'; end if;
  with ing as (
    select * from ingresos where borrado_at is null and creado_at > now() - interval '1 year'
  ), it as (
    select x.*, nullif(upper(trim(coalesce(x.sku_cargado, x.sku))), '') as clave
      from ingreso_items x join ing on ing.id = x.ingreso_id
     where x.estado <> 'descartado'
  ), claves as (
    select distinct clave from it where clave is not null
  ), prod as (
    select distinct on (upper(trim(r.sku))) upper(trim(r.sku)) as clave, coalesce(r.proveedor_manual, r.proveedor_auto) as proveedor
      from repo_productos r where upper(trim(r.sku)) in (select clave from claves)
     order by 1, r.updated_at desc
  ), lin as (
    select i.id, i.pedido_id, upper(trim(i.sku)) as clave, i.destino, i.cantidad_pedida, i.cantidad_recibida, i.recibido_completo,
           p.proveedor, p.creado_at, coalesce(p.unidad_medida, 'unidades') as unidad,
           least(p.cancelado_at,
                 case when i.movido_a is not null then coalesce(n.creado_at, i.recibido_at)
                      -- reemplazado_por apunta siempre al pedido MÁS NUEVO; la línea dejó de valer con el primero que la siguió.
                      when i.reemplazado_por is not null then coalesce((
                        select min(p2.creado_at) from repo_pedido_items i2 join repo_pedidos p2 on p2.id = i2.pedido_id
                         where i2.sku = i.sku and i2.cantidad_pedida > 0 and p2.proveedor = p.proveedor
                           and p2.creado_at > p.creado_at and p2.cancelado_at is null), n.creado_at)
                      when i.recibido_completo then i.recibido_at end) as cierra
      from repo_pedido_items i
      join repo_pedidos p on p.id = i.pedido_id
      left join repo_pedidos n on n.id = coalesce(i.reemplazado_por, i.movido_a)
     where i.cantidad_pedida > 0
  ), vivas as (
    select * from lin where cierra is null or cierra > (select min(creado_at) from ing)
  ), utiles as (
    select * from vivas where pedido_id in (select pedido_id from vivas where clave in (select clave from claves))
  )
  select jsonb_build_object(
    'ingresos', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'quien', quien, 'proveedor', proveedor, 'creado_at', creado_at,
        'estado', estado, 'fotos', fotos) order by creado_at desc) from ing), '[]'::jsonb),
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', it.id, 'ingreso_id', it.ingreso_id, 'tipo', it.tipo, 'clave', it.clave,
        'nombre', it.nombre, 'variante', it.variante, 'cantidad', it.cantidad, 'estado', it.estado, 'detalle', it.detalle, 'foto', it.foto,
        'proveedor', prod.proveedor) order by it.id) from it left join prod on prod.clave = it.clave), '[]'::jsonb),
    'lineas', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'oc', u.pedido_id, 'clave', u.clave, 'destino', u.destino,
        'pedida', u.cantidad_pedida, 'recibida', u.cantidad_recibida, 'completa', u.recibido_completo, 'proveedor', u.proveedor,
        'desde', u.creado_at, 'cierra', u.cierra, 'unidad', u.unidad,
        'nombre', (select r.nombre from repo_productos r where r.sku = u.clave)) order by u.creado_at, u.id) from utiles u), '[]'::jsonb)
  ) into v;
  return v;
end $$;
revoke all on function public.repo_recepcion_app() from public, anon;
grant execute on function public.repo_recepcion_app() to authenticated, service_role;

-- Las fotos del remito se abren desde esa pantalla (el bucket sigue siendo privado; escribe solo ingreso-api).
drop policy if exists ingreso_fotos_ver on storage.objects;
create policy ingreso_fotos_ver on storage.objects for select to authenticated
  using (bucket_id = 'ingreso-fotos' and public.tiene_sistema('reposicion', 'ingreso'));
