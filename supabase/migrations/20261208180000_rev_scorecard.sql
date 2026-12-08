-- Scorecard de revendedores (8/12/2026, pedido del usuario). Rentabilidad = lo que NOSOTROS le cobramos al revendedor
-- (precio_mayorista) − NUESTRO costo. Lo que el revendedor le cobra a su cliente se muestra, pero no entra en esa cuenta.

-- El costo de cada venta queda guardado: si después cambia, las ventas viejas no cambian de rentabilidad.
alter table public.rev_ordenes add column if not exists costo_unitario numeric;

create or replace function public.rev_ordenes_costo() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.costo_unitario is null then
    select i.costo into new.costo_unitario from public.rev_catalogo_info i where i.sku = new.sku and i.costo > 0;
  end if;
  return new;
end $$;
drop trigger if exists rev_ordenes_costo_t on public.rev_ordenes;
create trigger rev_ordenes_costo_t before insert on public.rev_ordenes
  for each row execute function public.rev_ordenes_costo();
revoke all on function public.rev_ordenes_costo() from public, anon, authenticated;

-- Las ventas anteriores toman el costo de hoy (no se guardaba).
update public.rev_ordenes o set costo_unitario = i.costo
  from public.rev_catalogo_info i
 where i.sku = o.sku and i.costo > 0 and o.costo_unitario is null;

-- Una fila por día (hora Argentina) y revendedor. Solo ventas confirmadas ('descontada'). `precio` y `costo` suman solo
-- las líneas que tienen los dos datos; `sin_dato` cuenta las que no. Muestra costos: pide el sistema Gestión.
create or replace function public.rev_scorecard_dias(p_desde date)
returns table (fecha date, revendedor_id bigint, revendedor text, ordenes integer, unidades integer, vendido numeric,
               precio numeric, costo numeric, sin_dato integer)
language sql stable security definer set search_path = public as $$
  select (o.creado_at at time zone 'America/Argentina/Buenos_Aires')::date, o.revendedor_id, r.nickname,
         count(distinct o.ml_order_id)::int, sum(o.cantidad)::int,
         coalesce(sum(o.cantidad * o.precio_unitario), 0),
         coalesce(sum(o.cantidad * o.precio_mayorista) filter (where o.costo_unitario is not null), 0),
         coalesce(sum(o.cantidad * o.costo_unitario) filter (where o.precio_mayorista is not null), 0),
         (count(*) filter (where o.precio_mayorista is null or o.costo_unitario is null))::int
  from public.rev_ordenes o
  join public.rev_revendedores r on r.id = o.revendedor_id
  where public.tiene_sistema('gestion') and o.estado = 'descontada'
    and (o.creado_at at time zone 'America/Argentina/Buenos_Aires')::date >= p_desde
  group by 1, 2, 3
  order by 1, 2
$$;
revoke all on function public.rev_scorecard_dias(date) from public, anon;
grant execute on function public.rev_scorecard_dias(date) to authenticated;
