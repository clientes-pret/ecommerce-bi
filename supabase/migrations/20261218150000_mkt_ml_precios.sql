-- Precios de hoy de Pret a Home en Mercado Libre por SKU y tipo de publicación, para las estrategias de precio de Marketing
-- con referencia «Mercado Libre» (precios-calc.js: tarjeta de Tienda Nube = cuotas de ML − X %, tachado = tachado de la
-- Clásica − X %). Lo llena reposicion/mkt_ml_precios_sync.py una vez por día (solo lee Mercado Libre).
-- Por tipo se guarda la publicación activa MÁS BARATA de ese SKU (precio de venta de hoy, con promoción).
create table if not exists mkt_ml_precios (
  sku text primary key,                 -- en mayúsculas
  clasica numeric,                      -- Clásica (gold_special): precio de venta hoy
  clasica_tachado numeric,              -- tachado de esa misma Clásica (sin promoción = su precio)
  c3 numeric, c6 numeric, c12 numeric,  -- 3 cuotas (gold_pro + 3x_campaign), 6 (gold_pro sin etiqueta), 12 (12x_campaign)
  items jsonb not null default '{}',    -- publicación usada por tipo {"C": "MLA…", "6": "MLA…"}
  visto_at timestamptz not null default now()
);
alter table mkt_ml_precios enable row level security;
drop policy if exists mkt_ml_precios_leer on mkt_ml_precios;
create policy mkt_ml_precios_leer on mkt_ml_precios for select to authenticated using (mkt_rol() is not null);
revoke all on mkt_ml_precios from anon, authenticated;
grant select on mkt_ml_precios to authenticated;
grant all on mkt_ml_precios to service_role;
