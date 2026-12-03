-- Revendedores en «Sistema mixto» (pedido del usuario, 3/12/2026): venden productos propios además de los nuestros.
-- Solo se registran las ventas de sus publicaciones vinculadas a un SKU, no se les imprimen etiquetas y cada día se les
-- entregan los paquetes (pantalla «Entregas del día»).
alter table public.rev_revendedores add column if not exists sistema_mixto boolean not null default false;

alter table public.rev_ordenes add column if not exists entregado_at     timestamptz; -- cuándo se le entregó el paquete
alter table public.rev_ordenes add column if not exists entregado_por    text;
-- Venta cancelada ya entregada y sin despachar: en esta fecha el stock se da por devuelto solo (7 días).
alter table public.rev_ordenes add column if not exists devolver_auto_at timestamptz;
create index if not exists rev_ordenes_devolver_auto_idx on public.rev_ordenes (devolver_auto_at) where devolver_auto_at is not null;

-- Operaciones → Devoluciones muestra qué día se va a dar por devuelta sola (cambia las columnas: se recrea).
drop function if exists public.rev_devoluciones_listar();
create function public.rev_devoluciones_listar()
returns table (id bigint, revendedor text, ml_order_id bigint, sku text, titulo text, cantidad integer, estado text,
               despachada boolean, reposicion text, devolucion jsonb, recibido_at timestamptz, recibido_por text,
               recibido_estado text, actualizado_at timestamptz, entregado_at timestamptz, devolver_auto_at timestamptz)
language sql stable security definer set search_path = public as $$
  select o.id, r.nickname, o.ml_order_id, o.sku, coalesce(i.titulo, p.nombre), o.cantidad, o.estado,
         o.despachada, o.reposicion, o.devolucion, o.recibido_at, o.recibido_por, o.recibido_estado, o.actualizado_at,
         o.entregado_at, o.devolver_auto_at
  from public.rev_ordenes o
  join public.rev_revendedores r on r.id = o.revendedor_id
  left join public.rev_catalogo_info i on i.sku = o.sku
  left join public.repo_productos p on p.sku = o.sku
  where public.rev_es_admin()
    and (o.reposicion = 'al_recibir' or o.devolucion is not null)
  order by (o.recibido_at is not null), o.actualizado_at desc
  limit 500
$$;
revoke all on function public.rev_devoluciones_listar() from public, anon;
grant execute on function public.rev_devoluciones_listar() to authenticated;
