-- Fabricación: las ventas de revendedores cuentan como ventas de depósito (sin canceladas), igual que en Reposición.
-- Mismas funciones de 20261211185504_fabricacion.sql; los permisos no cambian (create or replace los conserva).

create or replace function public.fab_productos() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  ayer date := (now() at time zone 'America/Argentina/Buenos_Aires')::date - 1;
begin
  if not public.tiene_sistema('fabricacion') then raise exception 'Sin permiso para Fabricación'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('sku', p.sku, 'nombre', p.nombre,
             'categoria', coalesce(p.categoria_manual, p.categoria_auto),
             'proveedor', coalesce(p.proveedor_manual, p.proveedor_auto),
             'v90', coalesce(v.u, 0)) order by coalesce(v.u, 0) desc, p.nombre)
    from repo_productos p
    left join (select sku, sum(cantidad) u from (
                 select sku, cantidad from repo_ventas_items
                 where estado <> 'cancelada' and fecha > ayer - 90 and fecha <= ayer
                 union all
                 select sku, cantidad from rev_ordenes
                 where estado <> 'cancelada'
                   and (creado_at at time zone 'America/Argentina/Buenos_Aires')::date between ayer - 89 and ayer) x
               group by sku) v on v.sku = p.sku
    where not coalesce(p.descontinuado, false)), '[]'::jsonb);
end $$;

-- p_dias: días para atrás (null = histórico, desde la primera venta guardada).
create or replace function public.fab_calcular(p_skus text[], p_dias int) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  ayer date := (now() at time zone 'America/Argentina/Buenos_Aires')::date - 1;
  desde date;
  inicio_fotos constant date := date '2026-08-12';
begin
  if not public.tiene_sistema('fabricacion') then raise exception 'Sin permiso para Fabricación'; end if;
  if p_dias is not null and (p_dias < 1 or p_dias > 3650) then raise exception 'Días fuera de rango'; end if;
  if coalesce(array_length(p_skus, 1), 0) > 2000 then raise exception 'Demasiados productos'; end if;
  desde := case when p_dias is null then date '2000-01-01' else ayer - p_dias + 1 end;

  return jsonb_build_object('desde', desde, 'hasta', ayer, 'inicio_fotos', inicio_fotos, 'filas', coalesce((
    with s as (select distinct unnest(p_skus) sku),
    -- Ventas propias + revendedores (salen del depósito, nunca de Full), sin canceladas.
    lineas as (
      select v.sku, v.fecha, v.cantidad, coalesce(c.logistic_type = 'fulfillment', false) es_full, false es_rev
      from repo_ventas_items v join s using (sku)
      left join repo_items_ml_cache c on v.canal like 'ml\_%' and c.item_id = v.item_id
      where v.estado <> 'cancelada' and v.fecha <= ayer
      union all
      select o.sku, (o.creado_at at time zone 'America/Argentina/Buenos_Aires')::date, o.cantidad, false, true
      from rev_ordenes o join s using (sku)
      where o.estado <> 'cancelada' and (o.creado_at at time zone 'America/Argentina/Buenos_Aires')::date <= ayer),
    vta as (
      select sku, fecha, sum(cantidad) u,
        coalesce(sum(cantidad) filter (where es_full), 0) uf,
        coalesce(sum(cantidad) filter (where not es_full), 0) ud,
        coalesce(sum(cantidad) filter (where es_rev), 0) ur
      from lineas group by sku, fecha),
    primera as (select sku, min(fecha) f from vta group by sku),
    -- Días que se miran de cada producto: desde el inicio de la ventana o su primera venta, lo más nuevo.
    rango as (
      select s.sku, greatest(desde, coalesce(pr.f, ayer + 1)) ini from s left join primera pr using (sku)),
    dias as (select r.sku, d::date fecha from rango r, generate_series(r.ini, ayer, interval '1 day') d),
    con_stock as (
      select f.sku, f.fecha, coalesce(f.stock_deposito,0) > 0 dep,
        coalesce(f.stock_full_pret,0) > 0 or coalesce(f.stock_full_lavan,0) > 0 full_
      from repo_stock_snapshot f join s using (sku)
      where f.fecha >= greatest(desde, inicio_fotos) and f.fecha <= ayer
        and (coalesce(f.stock_deposito,0) > 0 or coalesce(f.stock_full_pret,0) > 0 or coalesce(f.stock_full_lavan,0) > 0)),
    cuenta as (
      select d.sku, count(*) dias_periodo,
        count(*) filter (where d.fecha < inicio_fotos or cs.sku is not null or v.u > 0) dias_stock,
        count(*) filter (where d.fecha < inicio_fotos or cs.dep or v.ud > 0) dias_stock_dep,
        count(*) filter (where d.fecha < inicio_fotos or cs.full_ or v.uf > 0) dias_stock_full,
        count(*) filter (where d.fecha < inicio_fotos) dias_sin_dato,
        coalesce(sum(v.u), 0) ventas, coalesce(sum(v.ud), 0) ventas_dep, coalesce(sum(v.uf), 0) ventas_full, coalesce(sum(v.ur), 0) ventas_rev
      from dias d
      left join con_stock cs on cs.sku = d.sku and cs.fecha = d.fecha
      left join vta v on v.sku = d.sku and v.fecha = d.fecha
      group by d.sku),
    ultima as (
      select distinct on (f.sku) f.sku, f.stock_deposito, coalesce(f.stock_full_pret,0) + coalesce(f.stock_full_lavan,0) full_
      from repo_stock_snapshot f join s using (sku) order by f.sku, f.fecha desc)
    select jsonb_agg(jsonb_build_object(
      'sku', s.sku, 'nombre', p.nombre, 'categoria', coalesce(p.categoria_manual, p.categoria_auto),
      'primera_venta', pr.f, 'ventas', coalesce(c.ventas, 0),
      'ventas_dep', coalesce(c.ventas_dep, 0), 'ventas_full', coalesce(c.ventas_full, 0), 'ventas_rev', coalesce(c.ventas_rev, 0),
      'dias_periodo', coalesce(c.dias_periodo, 0), 'dias_stock', coalesce(c.dias_stock, 0), 'dias_sin_dato', coalesce(c.dias_sin_dato, 0),
      'dias_stock_dep', coalesce(c.dias_stock_dep, 0), 'dias_stock_full', coalesce(c.dias_stock_full, 0),
      'stock_deposito', coalesce(sv.stock, u.stock_deposito, 0),
      'stock_full', case when fv.sku is not null then coalesce(fv.full_pret,0) + coalesce(fv.full_lavan,0) else coalesce(u.full_, 0) end) order by s.sku)
    from s
    left join repo_productos p using (sku)
    left join primera pr using (sku)
    left join cuenta c using (sku)
    left join repo_stock_vivo sv using (sku)
    left join repo_full_vivo fv using (sku)
    left join ultima u using (sku)), '[]'::jsonb));
end $$;
