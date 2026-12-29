-- Rentabilidad por SKU: descontar el envío que Mercado Libre le cobra al vendedor (pedido del usuario, 29/12/2026).
-- Desde ~$33.000 lo paga el vendedor: sin esto los productos caros figuraban con mucha más rentabilidad de la real.

alter table repo_ventas_items
  add column if not exists envio_id   text,      -- Mercado Libre: número de envío (varios productos pueden viajar juntos)
  add column if not exists envio_unit numeric;   -- Mercado Libre: lo que cobró de envío, por unidad. null = sin dato todavía
create index if not exists repo_ventas_items_envio on repo_ventas_items (canal, envio_id) where envio_id is not null;

alter table repo_rentabilidad add column if not exists envio_unit numeric;
comment on column repo_rentabilidad.neto is 'facturado menos comisión y envío de Mercado Libre';

-- Igual que antes, y además guarda el número de envío.
create or replace function repo_ventas_poner_precio(p_canal text, p_lineas jsonb) returns integer
language plpgsql security definer set search_path to 'public' as $$
declare n integer;
begin
  update repo_ventas_items v set precio_unit = x.precio_unit, comision_unit = x.comision_unit, pago = x.pago, envio_id = x.envio_id
    from jsonb_to_recordset(p_lineas) as x(order_id text, item_id text, sku text, precio_unit numeric, comision_unit numeric, pago text, envio_id text)
   where v.canal = p_canal and v.order_id = x.order_id and v.item_id = x.item_id and v.sku = x.sku;
  get diagnostics n = row_count;
  return n;
end $$;

-- Envíos sin costo todavía, del más nuevo al más viejo.
create or replace function repo_envios_faltantes(p_canal text, p_dias integer, p_max integer) returns jsonb
language sql stable security definer set search_path to 'public' as $$
  select coalesce(jsonb_agg(envio_id), '[]') from (
    select envio_id from repo_ventas_items
     where canal = p_canal and envio_id is not null and envio_unit is null and precio_unit > 0 and estado = 'activa' and fecha > current_date - p_dias
     group by envio_id order by max(fecha) desc, envio_id desc limit p_max) t
$$;
revoke all on function repo_envios_faltantes(text, integer, integer) from public, anon, authenticated;
grant execute on function repo_envios_faltantes(text, integer, integer) to service_role;

-- El costo es del paquete: se reparte entre lo que viajó junto, en proporción al precio.
create or replace function repo_ventas_poner_envio(p_canal text, p_envios jsonb) returns integer
language plpgsql security definer set search_path to 'public' as $$
declare n integer;
begin
  with x as (
    select e.envio_id, e.costo from jsonb_to_recordset(p_envios) as e(envio_id text, costo numeric)
  ), t as (
    select v.envio_id, sum(v.precio_unit * v.cantidad) total from repo_ventas_items v join x using (envio_id)
     where v.canal = p_canal and v.estado = 'activa' and v.precio_unit > 0 group by 1
  )
  update repo_ventas_items v set envio_unit = round(v.precio_unit * x.costo / t.total, 2)
    from x join t using (envio_id)
   where v.canal = p_canal and v.envio_id = x.envio_id and v.estado = 'activa' and v.precio_unit > 0;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function repo_ventas_poner_envio(text, jsonb) from public, anon, authenticated;
grant execute on function repo_ventas_poner_envio(text, jsonb) to service_role;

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
           case when v.canal like 'ml%' then v.precio_unit - v.comision_unit - coalesce(v.envio_unit, 0)
                else v.precio_unit * (1 - coalesce(c.pct, 0.10)) end as neto, coalesce(v.envio_unit, 0) as env
      from repo_ventas_items v left join com c on c.canal = v.canal and c.pago = v.pago
     where v.estado = 'activa' and v.fecha > hoy - 120 and v.cantidad > 0 and v.precio_unit > 0 and v.sku <> ''
       and (v.canal like 'tn%' or (v.comision_unit is not null and (v.envio_unit is not null or v.envio_id is null)))
  ), habitual as (
    select k, percentile_cont(0.5) within group (order by d)::numeric h, count(*) dias
      from (select k, fecha, sum(neto * q) / sum(q) d from v group by k, fecha) t group by k
  ), r as (
    select v.k, sum(q) u, sum(p * q) fact, sum(neto * q) net, sum(env * q) env, max(h.h) h, max(h.dias) dias,
           coalesce(sum(q) filter (where neto < h.h * 0.75), 0) ru,
           sum(neto * q) filter (where neto < h.h * 0.75) rn,
           min(fecha) filter (where neto < h.h * 0.75) rd, max(fecha) filter (where neto < h.h * 0.75) rh
      from v join habitual h on h.k = v.k where v.fecha > hoy - 60 group by v.k
  )
  insert into repo_rentabilidad (sku, unidades, facturado, neto, costo_unit, ganancia, rentab_pct, precio_unit, neto_unit,
    neto_habitual, remate, remate_unidades, remate_baja_pct, remate_desde, remate_hasta, calculado_at, envio_unit)
  select r.k, r.u, round(r.fact), round(r.net), c.costo, round(r.net - c.costo * r.u),
         round((r.net / r.u - c.costo) / c.costo * 100, 1), round(r.fact / r.u), round(r.net / r.u), round(r.h),
         r.ru >= 5 and r.ru >= r.u * 0.5 and r.dias >= 4, r.ru,
         case when r.ru > 0 and r.h > 0 then round((1 - r.rn / r.ru / r.h) * 100) end, r.rd, r.rh, now(), round(r.env / r.u)
    from r left join costos c on c.k = r.k;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function repo_calcular_rentabilidad() from public, anon, authenticated;
grant execute on function repo_calcular_rentabilidad() to service_role;
