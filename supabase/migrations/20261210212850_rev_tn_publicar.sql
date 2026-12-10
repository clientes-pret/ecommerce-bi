-- Revendedores en Tienda Nube, fase 2 (10/12/2026): publicar productos del catálogo en la tienda del revendedor.
--
-- rev_catalogo_info pasa a guardar también cómo está armado el producto en la Tienda Nube de Pret (producto, atributos
-- y valores de cada variante, descripción con formato, peso y medidas). Lo llena el mismo rev_contenido_sync.py que ya
-- lee esos productos cada 6 h: no hay lecturas nuevas.
alter table public.rev_catalogo_info
  add column if not exists tn_producto      bigint,
  add column if not exists tn_nombre        text,
  add column if not exists tn_atributos     jsonb,
  add column if not exists tn_valores       jsonb,
  add column if not exists descripcion_html text,
  add column if not exists peso             numeric,
  add column if not exists alto             numeric,
  add column if not exists ancho            numeric,
  add column if not exists profundidad      numeric;

-- Mi Tienda Nube (portal del revendedor): estado de la conexión, sin token.
create or replace function public.rev_tn_mi_tienda()
returns table (store_id bigint, nombre text, url text, estado text, sincroniza boolean, conectado_at timestamptz, vinculadas integer)
language sql stable security definer set search_path = public as $$
  select t.store_id, t.nombre, t.url, t.estado, t.sincroniza, t.conectado_at,
         (select count(*)::int from public.rev_tn_publicaciones p where p.store_id = t.store_id)
  from public.rev_tn_tiendas t
  where t.revendedor_id = public.rev_mi_id()
  order by t.id
$$;
revoke all on function public.rev_tn_mi_tienda() from public, anon;
grant execute on function public.rev_tn_mi_tienda() to authenticated;

-- El revendedor logueado pide su propio link para conectar (o reconectar) su Tienda Nube. Sirve una vez y vence en 1 h.
create or replace function public.rev_tn_mi_link() returns text
language plpgsql security definer set search_path = public, extensions as $$
declare yo bigint := public.rev_mi_id(); est text; codigo text;
begin
  if yo is null then raise exception 'Tu usuario no es de un revendedor.'; end if;
  select estado into est from public.rev_revendedores where id = yo;
  if est in ('pendiente', 'inactivo') then raise exception 'Tu cuenta todavía no está habilitada: hablá con Pret a Home.'; end if;
  codigo := encode(gen_random_bytes(24), 'hex');
  insert into public.rev_tn_invitaciones (huella, revendedor_id, creada_por, vence_at)
  values (encode(digest(codigo, 'sha256'), 'hex'), yo, 'portal', now() + interval '1 hour');
  return codigo;
end $$;
revoke all on function public.rev_tn_mi_link() from public, anon;
grant execute on function public.rev_tn_mi_link() to authenticated;

-- Catálogo para Tienda Nube: agrupado por producto (como está en la tienda de Pret), con lo que ve el revendedor de
-- cada variante (stock ofrecido, precio mayorista y sugerido) y si ya está en su tienda. Búsqueda y páginas en la base.
create or replace function public.rev_tn_catalogo(p_q text default '', p_desde integer default 0, p_limite integer default 30)
returns table (grupo text, nombre text, foto text, stock_total integer, publicado boolean, variantes jsonb, total bigint)
language sql stable security definer set search_path = public as $$
  with yo as materialized (select public.rev_mi_id() as id, public.rev_es_admin() as admin),
  tienda as materialized (select t.store_id from public.rev_tn_tiendas t, yo where t.revendedor_id = yo.id and t.estado = 'activa'),
  mias as materialized (select distinct lower(trim(p.sku)) as sku from public.rev_tn_publicaciones p join tienda t on t.store_id = p.store_id),
  v as (
    select coalesce(i.fuente || ':' || i.tn_producto, 'sku:' || c.sku) as grupo,
           coalesce(i.tn_nombre, i.titulo, c.sku) as nombre,
           c.sku, i.tn_valores, i.fotos ->> 0 as foto,
           case when s.stock_ecomm is null then 0 else public.rev_ofrecido_de(s.stock_ecomm, c.colchon_override, yo.id) end as stock,
           case when i.costo is null or i.costo <= 0 then null else public.rev_precio_mayorista_sku(c.sku, i.costo, yo.id) end as mayorista,
           i.precio_sugerido, m.sku is not null as pub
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
                                        'sugerido', precio_sugerido, 'publicado', pub) order by sku) as variantes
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
$$;
revoke all on function public.rev_tn_catalogo(text, integer, integer) from public, anon;
grant execute on function public.rev_tn_catalogo(text, integer, integer) to authenticated;

-- Lo que ya está en mi Tienda Nube (vinculado): para la lista "En mi tienda" del portal.
create or replace function public.rev_tn_mis_vinculadas()
returns table (product_id bigint, variant_id bigint, sku text, titulo text, vinculo text, stock_ofrecido integer,
               ultima_cantidad_enviada integer, ultimo_envio_at timestamptz)
language sql stable security definer set search_path = public as $$
  select p.product_id, p.variant_id, p.sku, coalesce(i.titulo, p.sku), p.vinculo,
         case when s.stock_ecomm is null then null else public.rev_ofrecido_de(s.stock_ecomm, c.colchon_override, p.revendedor_id) end,
         p.ultima_cantidad_enviada, p.ultimo_envio_at
  from public.rev_tn_publicaciones p
  join public.rev_tn_tiendas t on t.store_id = p.store_id and t.revendedor_id = public.rev_mi_id()
  left join public.rev_catalogo c on c.sku = p.sku
  left join public.rev_catalogo_info i on i.sku = p.sku
  left join public.rev_stock_ofrecido s on s.sku = p.sku
  order by coalesce(i.titulo, p.sku)
$$;
revoke all on function public.rev_tn_mis_vinculadas() from public, anon;
grant execute on function public.rev_tn_mis_vinculadas() to authenticated;

-- Lo que necesita rev-tn para publicar un producto (grupo) en la tienda de un revendedor: contenido, stock ofrecido y
-- precio mayorista (que se carga como "costo" en su tienda) de cada variante del catálogo. Solo la llama la función.
create or replace function public.rev_tn_para_publicar(p_rev bigint, p_grupo text)
returns table (sku text, nombre text, titulo text, atributos jsonb, valores jsonb, descripcion_html text, descripcion text,
               fotos jsonb, precio_sugerido numeric, mayorista numeric, stock integer, peso numeric, alto numeric, ancho numeric, profundidad numeric)
language sql stable security definer set search_path = public as $$
  select c.sku, i.tn_nombre, coalesce(i.titulo, c.sku), i.tn_atributos, i.tn_valores, i.descripcion_html, i.descripcion,
         coalesce(i.fotos, '[]'::jsonb), i.precio_sugerido,
         case when i.costo is null or i.costo <= 0 then null else public.rev_precio_mayorista_sku(c.sku, i.costo, p_rev) end,
         case when s.stock_ecomm is null then 0 else public.rev_ofrecido_de(s.stock_ecomm, c.colchon_override, p_rev) end,
         i.peso, i.alto, i.ancho, i.profundidad
  from public.rev_catalogo c
  left join public.rev_catalogo_info i on i.sku = c.sku
  left join public.rev_stock_ofrecido s on s.sku = c.sku
  where c.habilitado
    and coalesce(i.fuente || ':' || i.tn_producto, 'sku:' || c.sku) = p_grupo
  order by c.sku
$$;
revoke all on function public.rev_tn_para_publicar(bigint, text) from public, anon, authenticated;
