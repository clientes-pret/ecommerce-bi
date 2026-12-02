-- Corrección (2/12/2026): «sin medidas» se decide por SKU, no por publicación: si CUALQUIERA de las publicaciones de Pret
-- del SKU (tradicional o de catálogo) tiene las 4 medidas, el SKU las tiene. Misma función, mismo tipo de resultado.
create or replace function public.rev_catalogo_publicaciones_pret()
returns table(sku text, tipo text, ml_item_id text, ml_variation_id bigint, catalog_product_id text, marca text, marca_propia boolean,
              titulo text, permalink text, cantidad integer, creada_at timestamptz, sin_medidas boolean)
language sql stable security definer set search_path to 'public' as $$
  with acceso as materialized (
    select (public.rev_mi_id() is not null or public.rev_es_admin()) as ok
  ), propias as (
    select lower(trim(m)) as m from public.rev_config c, jsonb_array_elements_text(c.valor) m where c.clave = 'marcas_propias'
  ), base as (
    select p.*, count(*) over (partition by p.sku, p.tipo) as n,
           max(p.creada_at) over (partition by p.sku) as mas_nueva,
           bool_or(p.medidas_leidas) over (partition by p.sku) as leidas_sku,
           bool_or(p.alto_cm is not null and p.ancho_cm is not null and p.largo_cm is not null and p.peso_g is not null) over (partition by p.sku) as tiene_medidas,
           row_number() over (partition by p.sku, p.tipo order by p.vendidas desc nulls last, p.ml_item_id) as rn
    from public.rev_pret_publicaciones p
    join public.rev_catalogo c on c.sku = p.sku and c.habilitado
    where (select ok from acceso)
  )
  select b.sku, b.tipo, b.ml_item_id, nullif(b.ml_variation_id, 0), b.catalog_product_id, b.marca,
         lower(trim(coalesce(b.marca, ''))) in (select m from propias),
         b.titulo, b.permalink, b.n::integer, b.mas_nueva,
         b.leidas_sku and not b.tiene_medidas
           and not exists (select 1 from public.rev_medidas_paquete m where m.sku = b.sku)
  from base b
  where b.rn = 1
  order by b.sku, b.tipo
$$;
