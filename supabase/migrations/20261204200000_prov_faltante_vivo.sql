-- Faltante para cubrir los próximos días (cobertura vigente, hoy 30), SIEMPRE VIVO, y compartido con el proveedor
-- (pedido del usuario, 4/12/2026: "lo importante es cuánto stock falta para cubrir los próximos 30 días... siempre
-- vivo para compartirlo con el proveedor y presionarlo").
--
-- prov_necesidad pasa a pisar el stock del cálculo diario con el vivo (repo_stock_vivo / repo_full_vivo) y a
-- recalcular "a reponer" con la misma cuenta que reposicion-api/stock_vivo.ts (units_to_order de core.py y el
-- corrimiento del tope de Full). La velocidad de venta no cambia.
--
-- El link del proveedor ahora muestra, además de lo pedido y pendiente, lo que hace falta de sus productos aunque
-- no esté pedido, y si es urgente. Sigue sin mostrar stock, ventas ni costos.

create or replace view prov_necesidad with (security_invoker = true) as
  with ult as (
    select distinct on (c.sku) c.*
      from repo_calculo_semanal c
     where c.semana_iso >= to_char(now() - interval '8 days', 'IYYY-"W"IW')
       and c.fecha_corrida > now() - interval '8 days'
     order by c.sku, c.fecha_corrida desc
  ), vivo as (
    select u.*, coalesce(nullif(u.coverage_days_usado, 0), 30) as cob,
           case when u.stock_deposito is not null and d.actualizado_at > u.fecha_corrida then d.stock else u.stock_deposito end as dep_hoy,
           case when u.stock_full_pret is not null and f.actualizado_at > u.fecha_corrida then f.full_pret else u.stock_full_pret end as full_hoy
      from ult u
      left join repo_stock_vivo d on d.sku = upper(trim(u.sku))
      left join repo_full_vivo f on f.sku = upper(trim(u.sku))
  ), nec as (
    select v.*,
           case when v.dep_hoy is distinct from v.stock_deposito and coalesce(v.vel_diaria_deposito, 0) > 0
                then greatest(0, round((v.vel_diaria_deposito * v.cob - v.dep_hoy)::numeric))::int
                else coalesce(v.a_reponer_deposito, 0) end as dep,
           case when v.full_hoy is distinct from v.stock_full_pret and coalesce(v.vel_diaria_full_pret, 0) > 0 then
                  case when v.a_reponer_full_pret < v.a_reponer_full_pret_sin_tope   -- el tope de Full estaba actuando
                       then least(greatest(0, round((v.vel_diaria_full_pret * v.cob - v.full_hoy)::numeric))::int,
                                  greatest(0, v.a_reponer_full_pret + v.stock_full_pret - v.full_hoy))
                       else greatest(0, round((v.vel_diaria_full_pret * v.cob - v.full_hoy)::numeric))::int end
                else coalesce(v.a_reponer_full_pret, 0) end as full_pret
      from vivo v
  ), base as (
    select n.*, greatest(0, floor(coalesce(n.dep_hoy, 0) - coalesce(n.vel_diaria_deposito, 0) * n.cob))::int as excedente
      from nec n
  ), final as (
    -- Lo de Full que entra en lo que sobra en depósito se mueve, no se compra.
    select b.*, case when b.full_pret > 0 and b.full_pret <= b.excedente then 0 else b.full_pret end as compra_full
      from base b
  )
  select sku, dep as deposito, compra_full as full_compra,
         coalesce(dep_hoy, 0)::int as stock_dep, coalesce(full_hoy, 0)::int as stock_full,
         (coalesce(vendido_deposito, 0) + coalesce(vendido_full_pret, 0))::int as vendido,
         -- Días hasta quedarse sin stock en lo que hay que comprar (null = nada que comprar o sin ventas).
         least(
           case when dep > 0 and vel_diaria_deposito > 0 and dep_hoy is not null then floor(greatest(dep_hoy, 0) / vel_diaria_deposito)::int end,
           case when compra_full > 0 and vel_diaria_full_pret > 0 then floor(greatest(full_hoy, 0) / vel_diaria_full_pret)::int end
         ) as dias
    from final;
revoke all on prov_necesidad from anon, authenticated;

-- Lo que ve un proveedor: sus productos pendientes de entregar más los que le faltan a la tienda. Un producto con
-- necesidad va a un solo proveedor: el del pedido abierto más nuevo y, si no hay, el asignado.
create or replace function prov_portal_productos(p_proveedor text)
returns table (sku text, pend_u integer, pend_b integer, desde timestamptz, vigente timestamptz, necesito integer, urgente boolean)
language sql stable security definer set search_path = public as $$
  with nec as materialized (
    select n.sku, n.deposito + n.full_compra as u, n.dias, coalesce(r.proveedor_manual, r.proveedor_auto) as asignado
      from prov_necesidad n join repo_productos r on r.sku = n.sku
     where n.deposito + n.full_compra > 0 and not coalesce(r.descontinuado, false)
       and not coalesce(r.fuera_de_temporada, false)
  ), abiertas as materialized (
    select distinct on (i.sku) i.sku, p.proveedor
      from repo_pedidos p join repo_pedido_items i on i.pedido_id = p.id
     where not i.recibido_completo and p.estado in ('enviado', 'recibido_parcial') and p.cancelado_at is null
     order by i.sku, coalesce(p.vigente_desde, p.creado_at) desc, p.id desc
  ), mias as (
    select n.sku, n.u, n.dias from nec n left join abiertas a on a.sku = n.sku
     where coalesce(a.proveedor, n.asignado) = p_proveedor and p_proveedor <> 'Otros'
  ), pend as (
    select * from prov_portal_pendiente(p_proveedor)
  )
  select coalesce(q.sku, m.sku), coalesce(q.pend_u, 0), coalesce(q.pend_b, 0), q.desde, q.vigente,
         coalesce(m.u, 0)::int, coalesce(m.dias <= 7, false)
    from pend q full join mias m on m.sku = q.sku
$$;
revoke all on function prov_portal_productos(text) from public, anon, authenticated;
grant execute on function prov_portal_productos(text) to service_role;

create or replace function prov_portal_datos(p_token text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v prov_links; v_prod jsonb;
begin
  select * into v from prov_links where token = p_token and baja_at is null;
  if not found then return null; end if;
  update prov_links set ultimo_acceso_at = now() where id = v.id;

  with items as materialized (
    select * from prov_portal_productos(v.proveedor)
  ), resp as (
    select distinct on (x.sku) x.* from prov_respuestas x
     where x.proveedor = v.proveedor order by x.sku, x.creado_at desc, x.id desc
  ), codigos as (
    select a.sku, string_agg(distinct a.codigo_proveedor, ', ') as codigo
      from cc_alias_sku a join cc_proveedores c on c.id = a.proveedor_id
     where v.proveedor = any (c.repo_nombres)
     group by a.sku
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'sku', q.sku, 'codigo', k.codigo, 'nombre', coalesce(r.nombre, c.producto, q.sku), 'color', c.color,
      'categoria', coalesce(r.categoria_manual, r.categoria_auto, 'Otros'),
      'pend_u', q.pend_u, 'pend_b', q.pend_b, 'desde', q.desde, 'necesito', q.necesito, 'urgente', q.urgente,
      'respuesta', case when rr.sku is not null then jsonb_build_object('cantidad', rr.cantidad, 'unidad', rr.unidad,
          'fecha', rr.fecha_entrega, 'no_entrega', rr.no_entrega, 'creado_at', rr.creado_at,
          'vieja', coalesce(rr.creado_at < q.vigente, false)) end)), '[]'::jsonb)
    into v_prod
    from items q
    left join repo_productos r on r.sku = q.sku
    left join cc_productos c on c.sku = q.sku
    left join resp rr on rr.sku = q.sku
    left join codigos k on k.sku = q.sku;

  return jsonb_build_object('proveedor', v.proveedor, 'ahora', now(),
    'cobertura', coalesce((select (valor #>> '{}')::numeric::int from repo_settings where clave = 'coverage_days'), 30),
    'productos', v_prod);
end $$;

-- p_items = [{"sku": "...", "cantidad": 12, "fecha": "2026-12-05", "no_entrega": false}]. Se guarda todo o nada.
create or replace function prov_portal_responder(p_token text, p_items jsonb)
returns integer language plpgsql security definer set search_path = public as $$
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
    values (v.id, v.proveedor, v_it.sku,
            case when (v_pend ->> 'pend_u')::int > 0 or (v_pend ->> 'pend_b')::int = 0 then 'unidades' else 'bultos' end,
            case when coalesce(v_it.no_entrega, false) then null else v_it.cantidad end,
            case when coalesce(v_it.no_entrega, false) then null else v_it.fecha end,
            coalesce(v_it.no_entrega, false));
    v_total := v_total + 1;
  end loop;
  return v_total;
end $$;
