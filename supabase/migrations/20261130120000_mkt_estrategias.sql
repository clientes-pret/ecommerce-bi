-- Marketing: estrategias de precio (definirlas, asignarlas a productos) y ventas por grupo de productos.
-- Esta etapa NO cambia precios en Tienda Nube: guarda las estrategias y a qué productos se asignan; las cuentas se ven en pantalla.

-- Grupos de cada producto: sus categorías de Tienda Nube y las de arriba ("CAMA", "CAMA > SÁBANAS", …). Lo carga mkt_sync.py.
alter table mkt_producto add column if not exists categorias text[] not null default '{}';

create table if not exists mkt_estrategias (
  id bigint generated always as identity primary key,
  nombre text not null check (length(btrim(nombre)) > 0),
  config jsonb not null default '{}'::jsonb,           -- ganancia mínima/máxima, descuentos y porcentajes (ver precios-calc.js)
  creada_por uuid default auth.uid(),
  creada_at timestamptz not null default now(),
  actualizada_at timestamptz not null default now()
);

-- Un producto tiene a lo sumo una estrategia.
create table if not exists mkt_estrategia_productos (
  product_id bigint primary key,
  estrategia_id bigint not null references mkt_estrategias(id) on delete cascade,
  asignado_por uuid default auth.uid(),
  asignado_at timestamptz not null default now()
);
create index if not exists mkt_estrategia_productos_est on mkt_estrategia_productos (estrategia_id);

alter table mkt_estrategias enable row level security;
alter table mkt_estrategia_productos enable row level security;
drop policy if exists mkt_estrategias_todo on mkt_estrategias;
create policy mkt_estrategias_todo on mkt_estrategias for all to authenticated using (mkt_rol() is not null) with check (mkt_rol() is not null);
drop policy if exists mkt_estrategia_productos_todo on mkt_estrategia_productos;
create policy mkt_estrategia_productos_todo on mkt_estrategia_productos for all to authenticated using (mkt_rol() is not null) with check (mkt_rol() is not null);
revoke all on mkt_estrategias, mkt_estrategia_productos from anon;
grant select, insert, update, delete on mkt_estrategias, mkt_estrategia_productos to authenticated, service_role;

-- Comisión real de Pago Nube por forma de pago (últimos 90 días de Pret a Home, de los reportes importados).
-- Solo devuelve porcentajes: el rol marketing no lee los movimientos.
create or replace function mkt_comisiones()
returns table (medio text, cuotas integer, pct numeric, ventas bigint, monto numeric)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if mkt_rol() is null then raise exception 'Sin permiso'; end if;
  return query
  select c.medio, c.cuotas::integer, round((1 - sum(c.neto) / nullif(sum(c.monto_venta), 0)) * 100, 2), count(*)::bigint, round(sum(c.monto_venta), 0)
  from cf_pagonube_movimientos c
  where c.tienda = 'pret' and not c.estimado and c.descripcion = 'Venta' and c.medio is not null and c.monto_venta > 0
    and c.fecha_creacion >= current_date - 90
  group by c.medio, c.cuotas
  having count(*) >= 5
  order by 1 desc, 2;
end $$;
revoke execute on function mkt_comisiones() from public, anon;
grant execute on function mkt_comisiones() to authenticated;

-- Cuánto de las ventas de la tienda se fue en publicidad (Meta + Google) en los últimos 30 días completos.
create or replace function mkt_publicidad_pct()
returns numeric language plpgsql stable security definer set search_path = public as $$
declare v_hoy date := (now() at time zone 'America/Argentina/Buenos_Aires')::date; v numeric;
begin
  if mkt_rol() is null then raise exception 'Sin permiso'; end if;
  select round(
    (select sum(a.inversion) from scorecard_ads_dia a where a.marca = 'pret' and a.plataforma in ('meta', 'google') and a.fecha between v_hoy - 30 and v_hoy - 1)
    / nullif((select sum(s.ventas) from scorecard_canal_dia s where s.marca = 'pret' and s.canal = 'tn' and s.fecha between v_hoy - 30 and v_hoy - 1), 0) * 100, 1)
  into v;
  return v;
end $$;
revoke execute on function mkt_publicidad_pct() from public, anon;
grant execute on function mkt_publicidad_pct() to authenticated;

-- Ventas por grupo de productos: p_dias completos hasta ayer, contra los p_dias anteriores. La fila con grupo '' es el total
-- de la tienda. Un producto cuenta en cada grupo al que pertenece, así que los grupos no se suman entre sí.
create or replace function mkt_ventas_grupos(p_dias integer default 30)
returns table (grupo text, productos bigint, con_ventas bigint, unidades bigint, ingresos numeric, unidades_antes bigint,
               ingresos_antes numeric, visitas bigint, stock bigint)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare v_hoy date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
begin
  if mkt_rol() is null then raise exception 'Sin permiso'; end if;
  return query
  with d as (
    select x.product_id,
           coalesce(sum(x.unidades) filter (where x.fecha >= v_hoy - p_dias), 0) as u,
           coalesce(sum(x.ingresos) filter (where x.fecha >= v_hoy - p_dias), 0) as i,
           coalesce(sum(x.unidades) filter (where x.fecha < v_hoy - p_dias), 0) as ua,
           coalesce(sum(x.ingresos) filter (where x.fecha < v_hoy - p_dias), 0) as ia,
           sum(x.visitas) filter (where x.fecha >= v_hoy - p_dias) as v
    from mkt_producto_dia x
    where x.fecha between v_hoy - 2 * p_dias and v_hoy - 1
    group by x.product_id
  ), p as (
    select m.product_id, m.publicado, m.categorias,
           (select coalesce(sum(greatest(coalesce((e->>'stock')::numeric, 0), 0)), 0) from jsonb_array_elements(m.variantes) e) as stock
    from mkt_producto m
  ), g as (
    select unnest(p.categorias) as grupo, p.product_id, p.publicado, p.stock from p
    union all
    select '', p.product_id, p.publicado, p.stock from p
  )
  select g.grupo,
         count(*) filter (where g.publicado)::bigint,
         count(*) filter (where d.u > 0)::bigint,
         coalesce(sum(d.u), 0)::bigint, round(coalesce(sum(d.i), 0), 0),
         coalesce(sum(d.ua), 0)::bigint, round(coalesce(sum(d.ia), 0), 0),
         sum(d.v)::bigint,
         coalesce(sum(g.stock) filter (where g.publicado), 0)::bigint
  from g left join d on d.product_id = g.product_id
  group by g.grupo
  order by 5 desc, 1;
end $$;
revoke execute on function mkt_ventas_grupos(integer) from public, anon;
grant execute on function mkt_ventas_grupos(integer) to authenticated;
