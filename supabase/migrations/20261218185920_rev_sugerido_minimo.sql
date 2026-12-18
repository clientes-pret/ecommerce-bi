-- Precio sugerido de revendedores nunca por debajo del mínimo (18/12/2026, pedido del usuario).
-- El sugerido es el precio de Pret en Tienda Nube (rev_catalogo_info.precio_sugerido, sin cambios). En productos con
-- precio mínimo, lo que se muestra/usa es el mayor entre ese y mínimo + 10 %, redondeado hacia arriba a $ 100
-- (ej. mínimo $ 59.900 → $ 65.900). Sin mínimo, el de Tienda Nube. Aplica al catálogo, la planilla masiva, la
-- Tienda Nube del revendedor (se publica con el sugerido) y la pantalla «Precios mínimos» del admin.

create or replace function public.rev_sugerido(p_tn numeric, p_minimo numeric)
returns numeric language sql immutable set search_path to 'public'
as $$
  select case when p_minimo is null or p_minimo <= 0 then p_tn
              else greatest(coalesce(p_tn, 0), ceil(p_minimo * 1.10 / 100) * 100) end
$$;
grant execute on function public.rev_sugerido(numeric, numeric) to authenticated, service_role;

create or replace function public.rev_catalogo_listar()
 returns table(sku text, titulo text, color text, medida text, categoria text, foto text, stock_ofrecido integer, precio_mayorista numeric, precio_sugerido numeric, precio_minimo numeric, ya_publicado boolean)
 language sql stable security definer set search_path to 'public'
as $function$
  with yo as materialized (
    select q.id, q.admin, public.rev_colchon_de(q.id) as colchon, public.rev_margen_de(q.id) as margen
    from (select public.rev_mi_id() as id, public.rev_es_admin() as admin) q
  ), mias as materialized (
    select distinct x.sku from public.rev_publicaciones x, yo where x.revendedor_id = yo.id and x.sku is not null
  )
  select c.sku,
         coalesce(i.titulo, r.nombre, p.producto),
         p.color, p.medida,
         coalesce(r.categoria_manual, r.categoria_auto, p.categoria),
         i.fotos ->> 0,
         case when s.stock_ecomm is null then 0
              else greatest(0, s.stock_ecomm - greatest(0, coalesce(c.colchon_override, yo.colchon))) end,
         case when i.costo is null or i.costo <= 0 then null
              else round(i.costo * (1 + coalesce(ms.margen, yo.margen) / 100)) end,
         public.rev_sugerido(i.precio_sugerido, c.precio_minimo),
         c.precio_minimo,
         m.sku is not null
  from public.rev_catalogo c
  cross join yo
  left join public.rev_stock_ofrecido s on s.sku = c.sku
  left join public.rev_catalogo_info i on i.sku = c.sku
  left join public.rev_margen_sku ms on ms.sku = c.sku
  left join public.cc_productos p on p.sku = c.sku
  left join public.repo_productos r on r.sku = c.sku
  left join mias m on m.sku = c.sku
  where c.habilitado and (yo.id is not null or yo.admin)
  order by c.sku
$function$;

create or replace function public.rev_catalogo_detalle(p_skus text[])
 returns table(sku text, titulo text, descripcion text, fotos jsonb, color text, medida text, categoria text, stock_ofrecido integer, precio_mayorista numeric, precio_sugerido numeric, precio_minimo numeric)
 language sql stable security definer set search_path to 'public'
as $function$
  select c.sku,
         coalesce(i.titulo, r.nombre, p.producto),
         i.descripcion,
         coalesce(i.fotos, '[]'::jsonb),
         p.color, p.medida,
         coalesce(r.categoria_manual, r.categoria_auto, p.categoria),
         public.rev_ofrecido_de(s.stock_ecomm, c.colchon_override, public.rev_mi_id()),
         public.rev_precio_mayorista_sku(c.sku, i.costo, public.rev_mi_id()),
         public.rev_sugerido(i.precio_sugerido, c.precio_minimo),
         c.precio_minimo
  from public.rev_catalogo c
  left join public.rev_stock_ofrecido s on s.sku = c.sku
  left join public.rev_catalogo_info i on i.sku = c.sku
  left join public.cc_productos p on p.sku = c.sku
  left join public.repo_productos r on r.sku = c.sku
  where c.habilitado and c.sku = any (p_skus) and (public.rev_mi_id() is not null or public.rev_es_admin())
  order by c.sku
  limit 1000
$function$;

create or replace function public.rev_tn_catalogo(p_q text default ''::text, p_desde integer default 0, p_limite integer default 30)
 returns table(grupo text, nombre text, foto text, stock_total integer, publicado boolean, variantes jsonb, total bigint)
 language sql stable security definer set search_path to 'public'
as $function$
  with yo as materialized (select public.rev_mi_id() as id, public.rev_es_admin() as admin),
  tienda as materialized (select t.store_id from public.rev_tn_tiendas t, yo where t.revendedor_id = yo.id and t.estado = 'activa'),
  mias as materialized (select distinct lower(trim(p.sku)) as sku from public.rev_tn_publicaciones p join tienda t on t.store_id = p.store_id),
  v as (
    select coalesce(i.fuente || ':' || i.tn_producto, 'sku:' || c.sku) as grupo,
           coalesce(i.tn_nombre, i.titulo, c.sku) as nombre,
           c.sku, i.tn_valores, i.fotos ->> 0 as foto,
           case when s.stock_ecomm is null then 0 else public.rev_ofrecido_de(s.stock_ecomm, c.colchon_override, yo.id) end as stock,
           case when i.costo is null or i.costo <= 0 then null else public.rev_precio_mayorista_sku(c.sku, i.costo, yo.id) end as mayorista,
           public.rev_sugerido(i.precio_sugerido, c.precio_minimo) as precio_sugerido, c.precio_minimo, m.sku is not null as pub
    from public.rev_catalogo c
    cross join yo
    left join public.rev_catalogo_info i on i.sku = c.sku
    left join public.rev_stock_ofrecido s on s.sku = c.sku
    left join mias m on m.sku = lower(trim(c.sku))
    where c.habilitado and (yo.id is not null or yo.admin)
  ),
  g as (
    select grupo, min(nombre) as nombre, min(foto) as foto, sum(stock)::int as stock_total, bool_or(pub) as publicado,
           jsonb_agg(jsonb_build_object('sku', sku, 'valores', tn_valores, 'stock', stock, 'mayorista', mayorista,
                                        'sugerido', precio_sugerido, 'minimo', precio_minimo, 'publicado', pub) order by sku) as variantes
    from v group by grupo
  ),
  f as (
    select * from g
    where coalesce(p_q, '') = ''
       or g.nombre ilike '%' || p_q || '%'
       or exists (select 1 from jsonb_array_elements(g.variantes) x where x->>'sku' ilike '%' || p_q || '%')
  )
  select f.grupo, f.nombre, f.foto, f.stock_total, f.publicado, f.variantes, count(*) over ()
  from f
  order by (f.stock_total > 0) desc, f.nombre
  offset greatest(0, p_desde) limit least(100, greatest(1, p_limite))
$function$;

create or replace function public.rev_tn_para_publicar(p_rev bigint, p_grupo text)
 returns table(sku text, nombre text, titulo text, atributos jsonb, valores jsonb, descripcion_html text, descripcion text, fotos jsonb, precio_sugerido numeric, mayorista numeric, stock integer, peso numeric, alto numeric, ancho numeric, profundidad numeric)
 language sql stable security definer set search_path to 'public'
as $function$
  select c.sku, i.tn_nombre, coalesce(i.titulo, c.sku), i.tn_atributos, i.tn_valores, i.descripcion_html, i.descripcion,
         coalesce(i.fotos, '[]'::jsonb), public.rev_sugerido(i.precio_sugerido, c.precio_minimo),
         case when i.costo is null or i.costo <= 0 then null else public.rev_precio_mayorista_sku(c.sku, i.costo, p_rev) end,
         case when s.stock_ecomm is null then 0 else public.rev_ofrecido_de(s.stock_ecomm, c.colchon_override, p_rev) end,
         i.peso, i.alto, i.ancho, i.profundidad
  from public.rev_catalogo c
  left join public.rev_catalogo_info i on i.sku = c.sku
  left join public.rev_stock_ofrecido s on s.sku = c.sku
  where c.habilitado
    and coalesce(i.fuente || ':' || i.tn_producto, 'sku:' || c.sku) = p_grupo
  order by c.sku
$function$;

-- Pantalla del admin: también el precio de Tienda Nube, para mostrar de dónde sale el sugerido.
drop function if exists public.rev_minimos_admin();
create function public.rev_minimos_admin()
returns table(sku text, titulo text, proveedor text, categoria text, foto text, precio_sugerido numeric,
              precio_minimo numeric, minimo_por text, minimo_at timestamptz, precio_tn numeric)
language sql stable security definer set search_path to 'public'
as $function$
  select c.sku,
         coalesce(i.titulo, r.nombre, p.producto),
         coalesce(r.proveedor_manual, r.proveedor_auto),
         coalesce(r.categoria_manual, r.categoria_auto, p.categoria),
         i.fotos ->> 0,
         public.rev_sugerido(i.precio_sugerido, c.precio_minimo),
         c.precio_minimo,
         u.por, u.creado_at,
         i.precio_sugerido
  from public.rev_catalogo c
  left join public.rev_catalogo_info i on i.sku = c.sku
  left join public.cc_productos p on p.sku = c.sku
  left join public.repo_productos r on r.sku = c.sku
  left join lateral (select m.por, m.creado_at from public.rev_minimo_cambios m where m.sku = c.sku order by m.creado_at desc limit 1) u on true
  where public.rev_es_admin() and (c.habilitado or c.precio_minimo is not null)
  order by c.sku
$function$;
revoke execute on function public.rev_minimos_admin() from public, anon;
grant execute on function public.rev_minimos_admin() to authenticated, service_role;
