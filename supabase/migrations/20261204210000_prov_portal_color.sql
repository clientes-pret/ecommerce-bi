-- Link del proveedor: cuando un producto no tiene color cargado se muestra el nombre de la variante de la tienda
-- (4/12/2026: en Guiwi 74 de 240 productos se veían todos con el mismo nombre). No suma datos de stock, ventas ni costos.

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
  ), variantes as (
    -- Nombre de la variante en la tienda ("1 1/2 / Grúas"): distingue los colores que no están cargados.
    select distinct on (upper(trim(x ->> 'sku'))) upper(trim(x ->> 'sku')) as clave, nullif(trim(x ->> 'nombre'), '') as variante
      from mkt_producto m
     cross join lateral jsonb_array_elements(case when jsonb_typeof(m.variantes) = 'array' then m.variantes else '[]'::jsonb end) x
     where upper(trim(x ->> 'sku')) in (select upper(trim(i.sku)) from items i)
     order by upper(trim(x ->> 'sku')), m.publicado desc nulls last, m.product_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'sku', q.sku, 'codigo', k.codigo, 'nombre', coalesce(r.nombre, c.producto, q.sku), 'color', coalesce(nullif(trim(c.color), ''), va.variante),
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
    left join codigos k on k.sku = q.sku
    left join variantes va on va.clave = upper(trim(q.sku));

  return jsonb_build_object('proveedor', v.proveedor, 'ahora', now(),
    'cobertura', coalesce((select (valor #>> '{}')::numeric::int from repo_settings where clave = 'coverage_days'), 30),
    'productos', v_prod);
end $$;
