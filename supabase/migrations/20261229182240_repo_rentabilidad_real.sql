-- Rentabilidad por SKU más real (pedido del usuario, 29/12/2026): además de comisión y envío de Mercado Libre,
-- descuenta impuestos (5,7 % del precio), el envío de Tiendanube que paga la tienda y la publicidad promedio del canal.
-- Desde acá 0 % = salir hecho. `neto`, `neto_habitual` y el aviso de remate siguen como antes (sin estos descuentos).

alter table repo_rentabilidad
  add column if not exists comision_unit   numeric,
  add column if not exists impuestos_unit  numeric,
  add column if not exists publicidad_unit numeric,
  add column if not exists final_unit      numeric;
comment on column repo_rentabilidad.ganancia is 'lo que queda después de comisión, envío, impuestos, publicidad y costo';
comment on column repo_rentabilidad.rentab_pct is 'ganancia final por cada $100 de costo: 0 = salir hecho';
comment on column repo_ventas_items.envio_unit is 'envío que pagó la tienda, por unidad. ML: lo que cobró Mercado Libre. Tiendanube: costo del envío menos lo que pagó el cliente. null = sin dato';

-- Tiendanube: el envío es de la orden entera; se reparte entre sus productos en proporción al precio.
create or replace function repo_ventas_poner_envio_tn(p_canal text, p_ordenes jsonb) returns integer
language plpgsql security definer set search_path to 'public' as $$
declare n integer;
begin
  if p_canal not like 'tn\_%' then raise exception 'solo para canales de Tiendanube'; end if;
  with x as (
    select o.order_id, o.costo from jsonb_to_recordset(p_ordenes) as o(order_id text, costo numeric)
  ), t as (
    select v.order_id, sum(v.precio_unit * v.cantidad) total from repo_ventas_items v join x using (order_id)
     where v.canal = p_canal and v.estado = 'activa' and v.precio_unit > 0 and v.cantidad > 0 group by 1
  )
  update repo_ventas_items v set envio_unit = round(v.precio_unit * x.costo / t.total, 2)
    from x join t using (order_id)
   where v.canal = p_canal and v.order_id = x.order_id and v.estado = 'activa' and v.precio_unit > 0 and v.cantidad > 0;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function repo_ventas_poner_envio_tn(text, jsonb) from public, anon, authenticated;
grant execute on function repo_ventas_poner_envio_tn(text, jsonb) to service_role;

-- Remate = la mayoría de las unidades de los últimos 60 días dejó 25 % menos (o peor) que lo habitual de ese producto.
create or replace function repo_calcular_rentabilidad() returns integer
language plpgsql security definer set search_path to 'public' as $$
declare n integer; hoy date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  imp numeric := coalesce((select nullif(valor #>> '{}', '')::numeric from (select to_jsonb(valor) valor from repo_settings where clave = 'rentab_impuestos_pct') s), 5.7) / 100;
begin
  delete from repo_rentabilidad where true;
  with com as (          -- comisión real de Pago Nube por tienda y forma de pago
    select 'tn_' || tienda as canal, case when medio = 'Transferencia' then 'transferencia' else 'tarjeta' end as pago,
           1 - sum(neto) / sum(monto_venta) as pct
      from cf_pagonube_movimientos
     where descripcion = 'Venta' and monto_venta > 0 and neto is not null and fecha_creacion >= hoy - 90
     group by 1, 2
  ), dia_ads as (      -- publicidad de cada canal: Mercado Ads en Mercado Libre; Meta + Google en Tiendanube
    select case when plataforma = 'ml' then 'ml_' else 'tn_' end || marca as canal, fecha, sum(inversion) inv
      from scorecard_ads_dia where inversion is not null and fecha > hoy - 60 and fecha < hoy group by 1, 2
  ), dia_ventas as (
    select canal, fecha, sum(precio_unit * cantidad) fact from repo_ventas_items
     where estado = 'activa' and precio_unit > 0 and cantidad > 0 and fecha > hoy - 60 and fecha < hoy group by 1, 2
  ), pub as (          -- gastado / vendido, solo con los días que tienen el gasto cargado
    select a.canal, sum(a.inv) / nullif(sum(v.fact), 0) pct from dia_ads a left join dia_ventas v using (canal, fecha) group by 1
  ), costos as (
    select distinct on (k) k, costo from (
      select upper(trim(sku)) k, costo, 1 o from scorecard_costos_ecomapp where costo > 0
      union all select upper(trim(sku)), costo, 2 from scorecard_costos_extra where costo > 0) t
    order by k, o
  ), v as (
    select upper(trim(v.sku)) k, v.fecha, v.cantidad::numeric q, v.precio_unit p,
           case when v.canal like 'ml%' then v.precio_unit - v.comision_unit - coalesce(v.envio_unit, 0)
                else v.precio_unit * (1 - coalesce(c.pct, 0.10)) end as neto, coalesce(v.envio_unit, 0) as env,
           case when v.canal like 'tn%' then coalesce(v.envio_unit, 0) else 0 end as env_tn,
           v.precio_unit * coalesce(b.pct, 0) as pub
      from repo_ventas_items v left join com c on c.canal = v.canal and c.pago = v.pago left join pub b on b.canal = v.canal
     where v.estado = 'activa' and v.fecha > hoy - 120 and v.cantidad > 0 and v.precio_unit > 0 and v.sku <> ''
       and (v.canal like 'tn%' or (v.comision_unit is not null and (v.envio_unit is not null or v.envio_id is null)))
  ), habitual as (
    select k, percentile_cont(0.5) within group (order by d)::numeric h, count(*) dias
      from (select k, fecha, sum(neto * q) / sum(q) d from v group by k, fecha) t group by k
  ), r as (
    select v.k, sum(q) u, sum(p * q) fact, sum(neto * q) net, sum(env * q) env, sum(env_tn * q) env_tn, sum(pub * q) pub, max(h.h) h, max(h.dias) dias,
           coalesce(sum(q) filter (where neto < h.h * 0.75), 0) ru,
           sum(neto * q) filter (where neto < h.h * 0.75) rn,
           min(fecha) filter (where neto < h.h * 0.75) rd, max(fecha) filter (where neto < h.h * 0.75) rh
      from v join habitual h on h.k = v.k where v.fecha > hoy - 60 group by v.k
  ), f as (            -- lo que queda al final: además, impuestos, publicidad y el envío de Tiendanube
    select r.*, net - env_tn - fact * imp - pub as fin from r
  )
  insert into repo_rentabilidad (sku, unidades, facturado, neto, costo_unit, ganancia, rentab_pct, precio_unit, neto_unit,
    neto_habitual, remate, remate_unidades, remate_baja_pct, remate_desde, remate_hasta, calculado_at, envio_unit,
    comision_unit, impuestos_unit, publicidad_unit, final_unit)
  select r.k, r.u, round(r.fact), round(r.net), c.costo, round(r.fin - c.costo * r.u),
         round((r.fin / r.u - c.costo) / c.costo * 100, 1), round(r.fact / r.u), round(r.net / r.u), round(r.h),
         r.ru >= 5 and r.ru >= r.u * 0.5 and r.dias >= 4, r.ru,
         case when r.ru > 0 and r.h > 0 then round((1 - r.rn / r.ru / r.h) * 100) end, r.rd, r.rh, now(), round(r.env / r.u),
         round((r.fact - r.net - (r.env - r.env_tn)) / r.u), round(r.fact * imp / r.u), round(r.pub / r.u), round(r.fin / r.u)
    from f r left join costos c on c.k = r.k;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function repo_calcular_rentabilidad() from public, anon, authenticated;
grant execute on function repo_calcular_rentabilidad() to service_role;
