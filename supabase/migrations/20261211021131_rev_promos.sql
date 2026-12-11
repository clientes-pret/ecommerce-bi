-- Revendedores: sección «Promociones» (11/12/2026, en prueba solo con FLORINDAHOME, id 4).
-- La función rev-publicar revisa cada 6 h las promociones de Mercado Libre de cada publicación vinculada activa,
-- calcula cuánto queda con el precio de cada una (misma cuenta que «Márgenes») y, si el revendedor eligió el modo
-- automático, entra a las que dejan su margen mínimo y sale de las que dejaron de dejarlo.
-- Solo revisa a los revendedores que tienen fila en rev_promo_config (eso es lo que limita la prueba a Florinda).

create table if not exists public.rev_promo_config (
  revendedor_id   bigint primary key references public.rev_revendedores(id) on delete cascade,
  margen_min      numeric not null default 10 check (margen_min >= 0 and margen_min < 90),
  auto            boolean not null default false,
  -- Ofertas relámpago en automático: 'manual' = el automático no las toca; si no, con qué stock entra.
  relampago       text not null default 'manual' check (relampago in ('manual', 'minimo', 'fijo', 'maximo')),
  relampago_fijo  integer check (relampago_fijo is null or relampago_fijo > 0),
  actualizado_at  timestamptz not null default now(),
  actualizado_por text
);

-- Una fila por publicación × promoción que ofrece (o en la que ya participa) en Mercado Libre.
create table if not exists public.rev_promos (
  revendedor_id bigint not null references public.rev_revendedores(id) on delete cascade,
  ml_item_id    text not null,
  clave         text not null,          -- tipo|promotion_id|offer_id
  tipo          text not null,
  promotion_id  text,
  offer_id      text,
  nombre        text,
  estado        text,                   -- candidate / pending / started / …
  inicio        timestamptz,
  fin           timestamptz,
  precio_actual numeric,                -- precio de la publicación al revisar
  precio_promo  numeric,                -- lo que pagaría el comprador
  precio_min    numeric,
  precio_max    numeric,
  aporte_ml     numeric,                -- lo que pone Mercado Libre del descuento (campañas co-fondeadas)
  queda         numeric,                -- por venta, después de comisión, cargo fijo, envío, impuestos y mayorista
  margen_pct    numeric,                -- queda / precio_promo
  stock_min     integer,
  stock_max     integer,
  problema      text,
  crudo         jsonb,
  visto_at      timestamptz not null default now(),
  primary key (revendedor_id, ml_item_id, clave)
);

-- Cuándo se revisó por última vez cada publicación (la cola de la revisión cada 6 h).
create table if not exists public.rev_promo_items (
  revendedor_id bigint not null references public.rev_revendedores(id) on delete cascade,
  ml_item_id    text not null,
  revisado_at   timestamptz not null default now(),
  error         text,
  primary key (revendedor_id, ml_item_id)
);

-- Registro de cada entrada / salida (a mano o automática).
create table if not exists public.rev_promo_acciones (
  id            bigserial primary key,
  revendedor_id bigint not null,
  ml_item_id    text not null,
  clave         text not null,
  tipo          text,
  accion        text not null check (accion in ('entrar', 'salir')),
  precio        numeric,
  stock         integer,
  margen_pct    numeric,
  por           text not null,          -- 'automático' o el mail de quien lo hizo
  ok            boolean not null,
  detalle       text,
  creado_at     timestamptz not null default now()
);
create index if not exists rev_promo_acciones_clave on public.rev_promo_acciones (revendedor_id, ml_item_id, clave, creado_at desc);

alter table public.rev_promo_config enable row level security;
alter table public.rev_promos enable row level security;
alter table public.rev_promo_items enable row level security;
alter table public.rev_promo_acciones enable row level security;
revoke all on public.rev_promo_config, public.rev_promos, public.rev_promo_items, public.rev_promo_acciones from anon, authenticated;
revoke all on sequence public.rev_promo_acciones_id_seq from anon, authenticated;

-- Próximas publicaciones a revisar: vinculadas activas de revendedores con la sección prendida, las nunca revisadas
-- primero y después las de revisión más vieja que p_horas.
create or replace function public.rev_promos_pendientes(p_horas integer, p_limite integer)
returns table (revendedor_id bigint, ml_item_id text)
language sql stable security definer set search_path = public as $$
  select p.revendedor_id, p.ml_item_id
  from (select distinct pu.revendedor_id, pu.ml_item_id
        from rev_publicaciones pu join rev_promo_config c on c.revendedor_id = pu.revendedor_id
        where pu.estado_ml = 'active' and pu.sku is not null) p
  left join rev_promo_items i on i.revendedor_id = p.revendedor_id and i.ml_item_id = p.ml_item_id
  where i.revisado_at is null or i.revisado_at < now() - make_interval(hours => p_horas)
  order by i.revisado_at nulls first, p.ml_item_id
  limit p_limite
$$;
revoke all on function public.rev_promos_pendientes(integer, integer) from public, anon, authenticated;

-- La prueba arranca con Florinda, en modo manual (el automático lo prende el usuario desde la pantalla).
insert into public.rev_promo_config (revendedor_id) values (4) on conflict do nothing;
