-- Rentabilidad por SKU en Reposición (pedido del usuario, 21/12/2026).
-- 1) Precio y comisión de cada venta. 2) Cálculo diario por SKU, con detección de remates.
-- No cambia ninguna cantidad sugerida. La marca «No reponer» va aparte, en 20261221190100_repo_no_reponer.sql.

alter table repo_ventas_items
  add column if not exists precio_unit   numeric,   -- lo que se cobró por unidad, con descuentos y sin envío
  add column if not exists comision_unit numeric,   -- Mercado Libre: cargo por venta por unidad (null en Tiendanube)
  add column if not exists pago          text;      -- Tiendanube: 'transferencia' (tuvo el descuento por medio de pago) | 'tarjeta'

create table if not exists repo_rentabilidad (
  sku             text primary key,
  unidades        integer not null,      -- vendidas en 60 días, con precio conocido
  facturado       numeric not null,
  neto            numeric not null,      -- facturado menos comisión
  costo_unit      numeric,
  ganancia        numeric,               -- neto - costo (sin envío ni publicidad)
  rentab_pct      numeric,               -- lo que queda por cada $100 de costo
  precio_unit     numeric,
  neto_unit       numeric,
  neto_habitual   numeric,               -- mediana de lo que quedó por unidad cada día con ventas (120 días)
  remate          boolean not null default false,
  remate_unidades integer,
  remate_baja_pct numeric,               -- cuánto menos que lo habitual, en promedio
  remate_desde    date,
  remate_hasta    date,
  calculado_at    timestamptz not null default now()
);
alter table repo_rentabilidad enable row level security;
revoke all on repo_rentabilidad from anon, authenticated;
grant all on repo_rentabilidad to service_role;

-- Completa el precio en ventas ya guardadas. Solo toca esas tres columnas, nunca cantidades ni estado.
create or replace function repo_ventas_poner_precio(p_canal text, p_lineas jsonb) returns integer
language plpgsql security definer set search_path to 'public' as $$
declare n integer;
begin
  update repo_ventas_items v set precio_unit = x.precio_unit, comision_unit = x.comision_unit, pago = x.pago
    from jsonb_to_recordset(p_lineas) as x(order_id text, item_id text, sku text, precio_unit numeric, comision_unit numeric, pago text)
   where v.canal = p_canal and v.order_id = x.order_id and v.item_id = x.item_id and v.sku = x.sku;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function repo_ventas_poner_precio(text, jsonb) from public, anon, authenticated;
grant execute on function repo_ventas_poner_precio(text, jsonb) to service_role;

-- Remate = la mayoría de las unidades de los últimos 60 días dejó 25 % menos (o peor) que lo habitual de ese producto.
create or replace function repo_calcular_rentabilidad() returns integer
language plpgsql security definer set search_path to 'public' as $$
declare n integer; hoy date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
begin
  delete from repo_rentabilidad where true;
  with com as (          -- comisión real de Pago Nube por tienda y forma de pago
    select 'tn_' || tienda as canal, case when medio = 'Transferencia' then 'transferencia' else 'tarjeta' end as pago,
           1 - sum(neto) / sum(monto_venta) as pct
      from cf_pagonube_movimientos
     where descripcion = 'Venta' and monto_venta > 0 and neto is not null and fecha_creacion >= hoy - 90
     group by 1, 2
  ), costos as (
    select distinct on (k) k, costo from (
      select upper(trim(sku)) k, costo, 1 o from scorecard_costos_ecomapp where costo > 0
      union all select upper(trim(sku)), costo, 2 from scorecard_costos_extra where costo > 0) t
    order by k, o
  ), v as (
    select upper(trim(v.sku)) k, v.fecha, v.cantidad::numeric q, v.precio_unit p,
           case when v.canal like 'ml%' then v.precio_unit - v.comision_unit
                else v.precio_unit * (1 - coalesce(c.pct, 0.10)) end as neto
      from repo_ventas_items v left join com c on c.canal = v.canal and c.pago = v.pago
     where v.estado = 'activa' and v.fecha > hoy - 120 and v.cantidad > 0 and v.precio_unit > 0 and v.sku <> ''
       and (v.canal like 'tn%' or v.comision_unit is not null)
  ), habitual as (
    select k, percentile_cont(0.5) within group (order by d)::numeric h, count(*) dias
      from (select k, fecha, sum(neto * q) / sum(q) d from v group by k, fecha) t group by k
  ), r as (
    select v.k, sum(q) u, sum(p * q) fact, sum(neto * q) net, max(h.h) h, max(h.dias) dias,
           coalesce(sum(q) filter (where neto < h.h * 0.75), 0) ru,
           sum(neto * q) filter (where neto < h.h * 0.75) rn,
           min(fecha) filter (where neto < h.h * 0.75) rd, max(fecha) filter (where neto < h.h * 0.75) rh
      from v join habitual h on h.k = v.k where v.fecha > hoy - 60 group by v.k
  )
  insert into repo_rentabilidad
  select r.k, r.u, round(r.fact), round(r.net), c.costo, round(r.net - c.costo * r.u),
         round((r.net / r.u - c.costo) / c.costo * 100, 1), round(r.fact / r.u), round(r.net / r.u), round(r.h),
         r.ru >= 5 and r.ru >= r.u * 0.5 and r.dias >= 4, r.ru,
         case when r.ru > 0 and r.h > 0 then round((1 - r.rn / r.ru / r.h) * 100) end, r.rd, r.rh, now()
    from r left join costos c on c.k = r.k;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function repo_calcular_rentabilidad() from public, anon, authenticated;
grant execute on function repo_calcular_rentabilidad() to service_role;
