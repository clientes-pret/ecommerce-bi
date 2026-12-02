-- Medidas del paquete de cada publicación de Pret a Home (2/12/2026): la lectura periódica de Mercado Libre ya trae los
-- atributos SELLER_PACKAGE_*; ahora se guardan para saber qué productos no las tienen (sin medidas no se calcula el envío
-- ni se puede publicar) y avisarlo en el catálogo.
alter table public.rev_pret_publicaciones
  add column if not exists alto_cm  numeric,
  add column if not exists ancho_cm numeric,
  add column if not exists largo_cm numeric,
  add column if not exists peso_g   numeric,
  add column if not exists medidas_leidas boolean not null default false;   -- true cuando la lectura ya miró las medidas

-- Misma función de siempre, con una columna más: sin_medidas = ni Pret ni algún revendedor las cargó. Solo es true si la
-- publicación ya se leyó con medidas (así, hasta la próxima lectura, nada se marca por error).
drop function if exists public.rev_catalogo_publicaciones_pret();
create function public.rev_catalogo_publicaciones_pret()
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
           row_number() over (partition by p.sku, p.tipo order by p.vendidas desc nulls last, p.ml_item_id) as rn
    from public.rev_pret_publicaciones p
    join public.rev_catalogo c on c.sku = p.sku and c.habilitado
    where (select ok from acceso)
  )
  select b.sku, b.tipo, b.ml_item_id, nullif(b.ml_variation_id, 0), b.catalog_product_id, b.marca,
         lower(trim(coalesce(b.marca, ''))) in (select m from propias),
         b.titulo, b.permalink, b.n::integer, b.mas_nueva,
         b.medidas_leidas and (b.alto_cm is null or b.ancho_cm is null or b.largo_cm is null or b.peso_g is null)
           and not exists (select 1 from public.rev_medidas_paquete m where m.sku = b.sku)
  from base b
  where b.rn = 1
  order by b.sku, b.tipo
$$;
revoke all on function public.rev_catalogo_publicaciones_pret() from public, anon;
grant execute on function public.rev_catalogo_publicaciones_pret() to authenticated, service_role;
