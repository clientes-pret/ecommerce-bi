-- Stock al instante para Reposición: depósito desde Ecomm-App (reposicion-api) y Full desde Mercado Libre
-- (reposicion/jobs/full_stock.py). La foto diaria (repo_stock_snapshot) y el cálculo no cambian.
-- Solo la clave de servicio: sin acceso para anon ni authenticated.

create table if not exists public.repo_stock_vivo (
  sku text primary key,               -- en mayúsculas, como viene de Ecomm-App
  stock integer not null,
  actualizado_at timestamptz not null
);

create table if not exists public.repo_full_vivo (
  sku text primary key,
  full_pret integer not null default 0,
  full_lavan integer not null default 0,
  actualizado_at timestamptz not null
);

create table if not exists public.repo_vivo_estado (
  clave text primary key,
  en_curso_at timestamptz,
  ultimo_ok_at timestamptz,
  resultado text
);

alter table public.repo_stock_vivo enable row level security;
alter table public.repo_full_vivo enable row level security;
alter table public.repo_vivo_estado enable row level security;
revoke all on public.repo_stock_vivo, public.repo_full_vivo, public.repo_vivo_estado from anon, authenticated;
grant all on public.repo_stock_vivo, public.repo_full_vivo, public.repo_vivo_estado to service_role;
