-- Fabricación (11/12/2026): herramienta simple para Martín. Elige productos, cuántos días mirar para atrás y cuántos
-- proyectar; ve ventas, días con stock, velocidad semanal, proyección y cuánto fabricar, y descarga el reporte.
-- No es una OC: no guarda nada en la base (la selección vive en el navegador).
--
-- Reglas (elegidas por el usuario el 11/12/2026):
--  * Ventas = las 4 tiendas/canales (repo_ventas_items, sin canceladas), días completos hasta ayer (hora AR).
--  * Días con stock = días con stock en cualquier lado (depósito, Full Pret o Full Laván) según repo_stock_snapshot,
--    o en los que hubo alguna venta (si se vendió, había). El stock diario se guarda desde el 12/08/2026: los días
--    anteriores cuentan como días con stock (decisión del usuario), pero nunca antes de la primera venta del producto
--    (si no, un producto nuevo quedaría diluido en días en que no existía). Un día posterior en que la foto no corrió
--    cuenta solo si hubo venta: si no, un producto agotado todo el mes figuraba con 2 días con stock.
--  * Velocidad separada por pool, como en Reposición (pedido del usuario 11/12/2026): depósito = Tiendanube + ML que
--    no es Full, sobre los días con stock en depósito; Full = ML Full, sobre los días con stock en Full (Pret o
--    Laván). Una venta de ML es Full si su publicación es `fulfillment` HOY (repo_items_ml_cache, mismo criterio que
--    core.ml_sales_full_split); sin dato cuenta como depósito, igual que en core. La velocidad semanal es la suma de
--    las dos. Proyección y "a fabricar" se calculan en la pantalla.
--  * repo_items_ml_cache solo guardaba publicaciones cerradas: desde esta versión weekly_calc.py guarda también las
--    activas y completa las viejas que falten (fab_items_ml_sin_tipo).
-- Sistema de acceso: 'fabricacion' (dueño y admin entran siempre).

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
    left join (select sku, sum(cantidad) u from repo_ventas_items
               where estado <> 'cancelada' and fecha > ayer - 90 and fecha <= ayer group by sku) v on v.sku = p.sku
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
    vta as (
      select v.sku, v.fecha, sum(v.cantidad) u,
        coalesce(sum(v.cantidad) filter (where c.logistic_type = 'fulfillment'), 0) uf,
        coalesce(sum(v.cantidad) filter (where c.logistic_type is distinct from 'fulfillment'), 0) ud
      from repo_ventas_items v join s using (sku)
      left join repo_items_ml_cache c on v.canal like 'ml\_%' and c.item_id = v.item_id
      where v.estado <> 'cancelada' and v.fecha <= ayer
      group by v.sku, v.fecha),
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
        coalesce(sum(v.u), 0) ventas, coalesce(sum(v.ud), 0) ventas_dep, coalesce(sum(v.uf), 0) ventas_full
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
      'ventas_dep', coalesce(c.ventas_dep, 0), 'ventas_full', coalesce(c.ventas_full, 0),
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

revoke all on function public.fab_productos() from public, anon;
revoke all on function public.fab_calcular(text[], int) from public, anon;
grant execute on function public.fab_productos() to authenticated;
grant execute on function public.fab_calcular(text[], int) to authenticated;

-- Publicaciones de ML con ventas guardadas que todavía no tienen tipo (Full o no) en repo_items_ml_cache.
-- La usa weekly_calc.py para completarlas de a poco. Solo para los jobs (service_role).
create or replace function public.fab_items_ml_sin_tipo(p_canal text) returns setof text
language sql stable security definer set search_path = public as $$
  select distinct v.item_id from repo_ventas_items v
  where v.canal = p_canal and coalesce(v.item_id, '') <> ''
    and not exists (select 1 from repo_items_ml_cache c where c.item_id = v.item_id)
$$;
revoke all on function public.fab_items_ml_sin_tipo(text) from public, anon, authenticated;
grant execute on function public.fab_items_ml_sin_tipo(text) to service_role;
