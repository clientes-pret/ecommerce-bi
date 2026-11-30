-- Kits virtuales de Mercado Libre (Pret a Home): propuestas que arma reposicion/kits_ml_sync.py y que el dueño o un
-- administrador publica desde la plataforma Kits Mercado Libre (función kits-api). Escriben solo el job y la función (clave de servicio).
create table if not exists public.kits_ml (
  id bigint generated always as identity primary key,
  clave text not null unique,                      -- ids de producto de ML ordenados: mismo kit = misma fila
  regla text not null,                             -- clave de REGLAS en reposicion/kits_ml_core.py
  solo_full boolean not null default false,
  talle text,
  titulo text not null,
  componentes jsonb not null,
  puntaje numeric not null default 0,
  suma_hoy numeric not null,                       -- lo que paga hoy el cliente por separado
  precio_kit numeric not null,                     -- precio propuesto (10 % menos)
  estimacion jsonb,                                -- comisión y envío según ML, y costo; null = no se pudo calcular
  estado text not null default 'propuesta' check (estado in ('propuesta', 'descartada', 'publicando', 'publicada')),
  ml_item_id text,
  permalink text,
  titulo_publicado text,
  precio_publicado numeric,
  foto_propia boolean not null default false,
  aviso text,                                      -- último error o advertencia al publicar o subir la foto
  publicado_por text,
  publicado_at timestamptz,
  descartado_por text,
  descartado_at timestamptz,
  creado_at timestamptz not null default now(),
  visto_at timestamptz not null default now()
);
create index if not exists kits_ml_estado on public.kits_ml (estado, puntaje desc);

alter table public.kits_ml enable row level security;
revoke all on public.kits_ml from anon, authenticated;
grant select on public.kits_ml to authenticated;
drop policy if exists kits_ml_lectura on public.kits_ml;
create policy kits_ml_lectura on public.kits_ml for select to authenticated using (public.cc_rol() in ('admin', 'dueno'));
