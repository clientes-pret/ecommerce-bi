-- Generador de cuotas de Mercado Libre (Pret a Home), dentro de la plataforma Kits Mercado Libre.
--   cuotas_ml               productos con alguna opción faltante (la reemplaza reposicion/cuotas_ml_sync.py cada día)
--   cuotas_ml_publicaciones lo creado desde la pantalla (función cuotas-api); la clave evita publicar dos veces
--   cuotas_ml_config        recargos sobre la Clásica y de qué precio se parte
-- Escriben solo el job y la función (clave de servicio).
create table if not exists public.cuotas_ml (
  up text primary key,                       -- user_product_id de ML sobre el que se publica
  ups text[] not null,                       -- todos los del mismo SKU (se revisan antes de publicar)
  sku text,
  titulo text not null,
  variante text,
  foto text,
  categoria text,
  tienen text[] not null,                    -- 'C','3','6','9','12'
  origen_item text not null,                 -- publicación de la que sale el precio
  origen_opcion text not null,
  origen_lista numeric not null,
  origen_hoy numeric,                        -- con la promoción vigente
  catalogo boolean not null default false,
  con_variantes boolean not null default false,
  stock integer not null default 0,
  "full" boolean not null default false,
  vendidas integer not null default 0,       -- unidades en ML Pret en 90 días
  visto_at timestamptz not null default now()
);

create table if not exists public.cuotas_ml_publicaciones (
  up text not null,
  opcion text not null check (opcion in ('C', '3', '6', '12')),
  estado text not null default 'publicando' check (estado in ('publicando', 'publicada', 'revisar')),
  sku text,
  titulo text,
  precio numeric not null,
  ml_item_id text,
  permalink text,
  aviso text,
  publicado_por text,
  publicado_at timestamptz not null default now(),
  primary key (up, opcion)
);

create table if not exists public.cuotas_ml_config (
  id integer primary key default 1 check (id = 1),
  recargo_3 numeric not null default 13.6,
  recargo_6 numeric not null default 22.2,
  recargo_12 numeric not null default 41.5,
  base text not null default 'hoy' check (base in ('hoy', 'lista')),
  actualizado_por text,
  actualizado_at timestamptz
);
insert into public.cuotas_ml_config (id) values (1) on conflict (id) do nothing;

do $$
declare t text;
begin
  foreach t in array array['cuotas_ml', 'cuotas_ml_publicaciones', 'cuotas_ml_config'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_lectura', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.tiene_sistema(''kits''))', t || '_lectura', t);
  end loop;
end $$;
