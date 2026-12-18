-- Códigos universales generados para publicaciones de revendedores (18/12/2026, pedido del usuario).
-- Pret fabrica y no tiene códigos registrados. Cuando la categoría de ML exige GTIN y no acepta EMPTY_GTIN_REASON,
-- rev-publicar usa un EAN-13 con formato válido (779…) y lo guarda acá por revendedor y SKU para reutilizarlo.
create table if not exists rev_gtin_generado (
  revendedor_id bigint not null references rev_revendedores(id) on delete cascade,
  sku text not null,
  gtin text not null unique check (gtin ~ '^[0-9]{13}$'),
  creado_at timestamptz not null default now(),
  primary key (revendedor_id, sku)
);

alter table rev_gtin_generado enable row level security;
revoke all on rev_gtin_generado from anon, authenticated;
