-- Panel «Precios bajos» de revendedores (1/12/2026): resultado del último cálculo de cada publicación activa y registro de
-- los cambios de precio hechos desde el panel. Solo las lee y escribe la función rev-publicar (servicio): sin políticas.
create table if not exists public.rev_precios_analisis (
  revendedor_id  bigint not null references public.rev_revendedores(id) on delete cascade,
  ml_item_id     text not null,
  sku            text,
  titulo         text,
  estado_ml      text,
  tipo           text,
  catalogo       boolean,
  permalink      text,
  categoria      text,
  precio         numeric,            -- precio vigente (con promoción, si la hay)
  precio_lista   numeric,
  envio_gratis   boolean,
  envio_si_paga  numeric,            -- envío cuando es a cargo del vendedor
  costo          numeric,            -- mayorista del revendedor
  cargo          numeric,
  envio          numeric,            -- el que paga hoy
  impuestos      numeric,
  impuestos_pct  numeric,
  queda          numeric,
  queda_pct      numeric,
  pret           numeric,            -- publicación más barata de Pret a Home
  pierde         boolean not null default false,
  bajo_pret      boolean not null default false,
  opciones       jsonb not null default '[]'::jsonb,
  problema       text,
  calculado_at   timestamptz not null default now(),
  primary key (revendedor_id, ml_item_id)
);
create table if not exists public.rev_precio_cambios (
  id               bigint generated always as identity primary key,
  revendedor_id    bigint not null,
  ml_item_id       text not null,
  precio_anterior  numeric not null,
  precio_nuevo     numeric not null,
  por              text,
  ok               boolean not null,
  detalle          text,
  creado_at        timestamptz not null default now()
);
alter table public.rev_precios_analisis enable row level security;
alter table public.rev_precio_cambios enable row level security;
revoke all on table public.rev_precios_analisis, public.rev_precio_cambios from anon, authenticated;
grant select, insert, update, delete on table public.rev_precios_analisis, public.rev_precio_cambios to service_role;

-- Publicaciones activas sin calcular o calculadas hace más de p_horas (primero las nunca calculadas).
create or replace function public.rev_precios_pendientes(p_horas int, p_limite int)
returns table (revendedor_id bigint, ml_item_id text)
language sql stable security definer set search_path = public as $$
  select p.revendedor_id, p.ml_item_id
    from (select distinct x.revendedor_id, x.ml_item_id from rev_publicaciones x where x.estado_ml = 'active' and x.sku is not null) p
    join rev_revendedores r on r.id = p.revendedor_id and r.estado in ('activo', 'pausado', 'inactivo')
    left join rev_precios_analisis a on a.revendedor_id = p.revendedor_id and a.ml_item_id = p.ml_item_id
   where a.calculado_at is null or a.calculado_at < now() - make_interval(hours => p_horas)
   order by a.calculado_at nulls first, p.revendedor_id, p.ml_item_id
   limit p_limite
$$;

-- Cuánto hay calculado (para avisar en el panel mientras se completa).
create or replace function public.rev_precios_avance(p_rev bigint)
returns table (activas bigint, calculadas bigint, con_problema bigint, mas_viejo timestamptz, mas_nuevo timestamptz)
language sql stable security definer set search_path = public as $$
  select count(*), count(a.ml_item_id), count(a.problema), min(a.calculado_at), max(a.calculado_at)
    from (select distinct x.revendedor_id, x.ml_item_id from rev_publicaciones x
           where x.estado_ml = 'active' and x.sku is not null and (p_rev is null or x.revendedor_id = p_rev)) p
    left join rev_precios_analisis a on a.revendedor_id = p.revendedor_id and a.ml_item_id = p.ml_item_id
$$;
revoke all on function public.rev_precios_pendientes(int, int), public.rev_precios_avance(bigint) from public, anon, authenticated;
grant execute on function public.rev_precios_pendientes(int, int), public.rev_precios_avance(bigint) to service_role;
