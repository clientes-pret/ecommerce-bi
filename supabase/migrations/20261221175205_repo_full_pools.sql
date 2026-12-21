-- Depósitos Full (inventory_id) y su SKU, según la última lectura completa del catálogo de Mercado Libre (la hace el
-- job diario). Con esto la lectura de cada hora pregunta solo el stock de cada depósito, sin releer las ~5.700
-- publicaciones: el 21/12/2026 Mercado Libre empezó a rechazar esa consulta por exceso (429/403).
create table if not exists repo_full_pools (
  inventory_id text primary key,
  canal        text not null,
  sku          text not null,
  visto_at     timestamptz not null
);
create index if not exists repo_full_pools_canal on repo_full_pools (canal, visto_at);
alter table repo_full_pools enable row level security;
revoke all on repo_full_pools from anon, authenticated;
grant all on repo_full_pools to service_role;
