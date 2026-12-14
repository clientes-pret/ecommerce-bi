-- Revendedores en Tienda Nube, fase 3 (14/12/2026): las ventas de la tienda del revendedor se registran en rev_ordenes,
-- igual que las de Mercado Libre, así el descuento de stock en Ecomm-App, la cuenta del revendedor y el scorecard las
-- toman sin cambios. Solo cuentan las variantes publicadas o vinculadas desde el panel (rev_tn_publicaciones).

-- De qué canal es cada venta. En las de Tienda Nube, `ml_order_id` guarda el id de la orden de Tienda Nube (no chocan:
-- los de ML tienen 13 dígitos o más, los de Tienda Nube 10) y `tn_store_id` la tienda.
alter table public.rev_ordenes add column if not exists canal text not null default 'ml';
alter table public.rev_ordenes drop constraint if exists rev_ordenes_canal_check;
alter table public.rev_ordenes add constraint rev_ordenes_canal_check check (canal in ('ml', 'tn'));
alter table public.rev_ordenes add column if not exists tn_store_id bigint;
-- Número de venta que ve el revendedor en su Tienda Nube (#123); el id interno no se muestra.
alter table public.rev_ordenes add column if not exists tn_numero bigint;

-- Avisos de ventas de Tienda Nube (order/paid, order/cancelled): se anotan al llegar y se procesan en el momento; si
-- algo falla, la corrida de cada 5 minutos los reintenta (hasta 5 veces). Una fila por orden: el último aviso pisa.
create table if not exists public.rev_tn_avisos (
  id            bigint generated always as identity primary key,
  store_id      bigint not null,
  order_id      bigint not null,
  evento        text not null,
  recibido_at   timestamptz not null default now(),
  procesado_at  timestamptz,
  intentos      integer not null default 0,
  error         text,
  resultado     jsonb,
  unique (store_id, order_id)
);
create index if not exists rev_tn_avisos_pendientes on public.rev_tn_avisos (recibido_at) where procesado_at is null and intentos < 5;
alter table public.rev_tn_avisos enable row level security;
revoke all on public.rev_tn_avisos from anon, authenticated;
