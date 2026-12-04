-- Primero consulta, después OC (4/12/2026): con lo que contestó el proveedor se arma el pedido y, a elección,
-- se cancela lo viejo que no se vuelve a pedir. Todo en un solo paso.

-- La respuesta que dio lugar a una OC se copia a nombre de esa OC: si no, el pedido nuevo la dejaría "vieja"
-- y se perdería la fecha comprometida.
alter table prov_respuestas add column if not exists oc_id bigint;

create or replace function prov_confirmar(p_clave uuid, p_proveedor text, p_items jsonb default '[]'::jsonb,
                                          p_cancelar bigint[] default '{}'::bigint[], p_titulo text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_oc bigint; v_accion uuid; v_con boolean; v_resp jsonb; v_canc integer := coalesce(cardinality(p_cancelar), 0);
begin
  perform prov_permiso();
  if p_clave is null then raise exception 'Falta la clave del pedido'; end if;
  if coalesce(trim(p_proveedor), '') = '' then raise exception 'Falta el proveedor'; end if;
  -- Doble clic o reintento: el pedido ya se creó.
  select id into v_oc from repo_pedidos where clave_origen = p_clave;
  if v_oc is not null then return jsonb_build_object('oc', v_oc, 'accion', null, 'canceladas', 0); end if;

  p_items := coalesce(p_items, '[]'::jsonb);
  if jsonb_typeof(p_items) <> 'array' then raise exception 'No hay productos'; end if;
  v_con := exists (select 1 from jsonb_to_recordset(p_items) as x(sku text, cantidad integer) where x.cantidad > 0);
  if not v_con and v_canc = 0 then raise exception 'No hay nada para pedir ni para cancelar'; end if;

  if v_canc > 0 then
    -- Solo líneas abiertas de este proveedor y de productos que no van en el pedido nuevo.
    if (select count(*) from repo_pedido_items i join repo_pedidos p on p.id = i.pedido_id
         where i.id = any (p_cancelar) and p.proveedor = p_proveedor and not i.recibido_completo and p.estado <> 'cancelado'
           and not exists (select 1 from jsonb_to_recordset(p_items) as x(sku text, cantidad integer)
                            where x.sku = i.sku and x.cantidad > 0)) <> v_canc then
      raise exception 'Lo pendiente cambió mientras revisabas: actualizá la página';
    end if;
    v_accion := prov_resolver_lineas(p_cancelar, 'cancelar');
  end if;

  if v_con then
    -- Respuestas vigentes de lo que se va a pedir, antes de crear el pedido.
    select coalesce(jsonb_agg(jsonb_build_object('link', r.link_id, 'sku', r.sku, 'cantidad', x.cantidad, 'fecha', r.fecha_entrega)), '[]'::jsonb)
      into v_resp
      from jsonb_to_recordset(p_items) as x(sku text, cantidad integer)
      join lateral (select * from prov_respuestas y where y.proveedor = p_proveedor and y.sku = x.sku
                     order by y.creado_at desc, y.id desc limit 1) r on true
     where x.cantidad > 0 and not r.no_entrega
       and r.creado_at >= coalesce((select max(coalesce(o.vigente_desde, o.creado_at))
             from repo_pedidos o join repo_pedido_items i on i.pedido_id = o.id
            where o.proveedor = p_proveedor and i.sku = x.sku and not i.recibido_completo
              and o.estado in ('enviado', 'recibido_parcial') and o.cancelado_at is null), r.creado_at);

    v_oc := prov_crear_pedido(p_clave, p_proveedor, p_items, 'unidades', p_titulo);

    insert into prov_respuestas (link_id, proveedor, sku, unidad, cantidad, fecha_entrega, no_entrega, oc_id)
    select (a ->> 'link')::uuid, p_proveedor, a ->> 'sku', 'unidades', least((a ->> 'cantidad')::int, 100000), (a ->> 'fecha')::date, false, v_oc
      from jsonb_array_elements(v_resp) a;
  end if;

  return jsonb_build_object('oc', v_oc, 'accion', v_accion, 'canceladas', v_canc);
end $$;

revoke all on function prov_confirmar(uuid, text, jsonb, bigint[], text) from public, anon;
grant execute on function prov_confirmar(uuid, text, jsonb, bigint[], text) to authenticated, service_role;
