-- Link del proveedor: las entregas se contestan SIEMPRE en unidades (pedido del usuario, 10/12/2026), aunque lo ya
-- pedido esté en bultos (ej. Sueño Fueguino: 67 de 136 productos con pedido solo en bultos, el link pedía "bultos").
-- Igual a la versión anterior salvo la columna unidad. Al 10/12 no había ninguna respuesta guardada en bultos.
create or replace function public.prov_portal_responder(p_token text, p_items jsonb)
returns integer language plpgsql security definer set search_path to 'public' as $function$
declare
  v prov_links; v_it record; v_mios jsonb; v_pend jsonb; v_n integer; v_hoy date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  v_total integer := 0;
begin
  select * into v from prov_links where token = p_token and baja_at is null for update;
  if not found then return null; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then raise exception 'No hay respuestas para guardar'; end if;
  v_n := jsonb_array_length(p_items);
  if v_n = 0 then raise exception 'No hay respuestas para guardar'; end if;
  if v_n > 600 then raise exception 'Son demasiados productos de una vez'; end if;
  -- Tope contra abusos: 3000 respuestas por hora y por link.
  if (select count(*) from prov_respuestas where link_id = v.id and creado_at > now() - interval '1 hour') + v_n > 3000 then
    raise exception 'Se mandaron demasiadas respuestas seguidas: probá de nuevo en un rato';
  end if;

  -- La lista se calcula una sola vez por envío.
  select coalesce(jsonb_object_agg(q.sku, to_jsonb(q)), '{}'::jsonb) into v_mios from prov_portal_productos(v.proveedor) q;

  for v_it in select * from jsonb_to_recordset(p_items) as x(sku text, cantidad integer, fecha date, no_entrega boolean) loop
    v_pend := v_mios -> v_it.sku;
    if v_pend is null then raise exception 'El producto % ya no está en tu lista: actualizá la página', left(coalesce(v_it.sku, '?'), 80); end if;
    if not coalesce(v_it.no_entrega, false) then
      if v_it.cantidad is null and v_it.fecha is null then raise exception 'Falta la cantidad o la fecha de %', v_it.sku; end if;
      if v_it.cantidad is not null and (v_it.cantidad < 1 or v_it.cantidad > 100000) then raise exception 'Cantidad inválida en %', v_it.sku; end if;
      if v_it.fecha is not null and (v_it.fecha < v_hoy or v_it.fecha > v_hoy + 365) then
        raise exception 'La fecha de % tiene que ser de hoy en adelante', v_it.sku;
      end if;
    end if;
    insert into prov_respuestas (link_id, proveedor, sku, unidad, cantidad, fecha_entrega, no_entrega)
    values (v.id, v.proveedor, v_it.sku, 'unidades',
            case when coalesce(v_it.no_entrega, false) then null else v_it.cantidad end,
            case when coalesce(v_it.no_entrega, false) then null else v_it.fecha end,
            coalesce(v_it.no_entrega, false));
    v_total := v_total + 1;
  end loop;
  return v_total;
end $function$;
