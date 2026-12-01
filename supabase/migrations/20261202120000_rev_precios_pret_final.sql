-- Panel «Precios bajos»: se compara contra el precio FINAL de Pret a Home (con su promoción), no contra el de lista, y se
-- guarda el detalle del paquete que explica el envío. `version` marca qué cálculo es cada fila: las anteriores (null) se
-- vuelven a calcular solas desde la corrida de cada minuto. Aplicada el 2/12/2026.
alter table public.rev_precios_analisis
  add column if not exists pret_final numeric,
  add column if not exists paquete jsonb,
  add column if not exists version smallint;

create or replace function public.rev_precios_pendientes(p_horas int, p_limite int)
returns table (revendedor_id bigint, ml_item_id text)
language sql stable security definer set search_path = public as $$
  select p.revendedor_id, p.ml_item_id
    from (select distinct x.revendedor_id, x.ml_item_id from rev_publicaciones x where x.estado_ml = 'active' and x.sku is not null) p
    join rev_revendedores r on r.id = p.revendedor_id and r.estado in ('activo', 'pausado', 'inactivo')
    left join rev_precios_analisis a on a.revendedor_id = p.revendedor_id and a.ml_item_id = p.ml_item_id
   where a.calculado_at is null or a.version is distinct from 2 or a.calculado_at < now() - make_interval(hours => p_horas)
   order by a.calculado_at nulls first, p.revendedor_id, p.ml_item_id
   limit p_limite
$$;

create or replace function public.rev_precios_avance(p_rev bigint)
returns table (activas bigint, calculadas bigint, con_problema bigint, mas_viejo timestamptz, mas_nuevo timestamptz)
language sql stable security definer set search_path = public as $$
  select count(*), count(a.ml_item_id) filter (where a.version = 2), count(a.problema) filter (where a.version = 2), min(a.calculado_at), max(a.calculado_at)
    from (select distinct x.revendedor_id, x.ml_item_id from rev_publicaciones x
           where x.estado_ml = 'active' and x.sku is not null and (p_rev is null or x.revendedor_id = p_rev)) p
    left join rev_precios_analisis a on a.revendedor_id = p.revendedor_id and a.ml_item_id = p.ml_item_id
$$;
revoke all on function public.rev_precios_pendientes(int, int), public.rev_precios_avance(bigint) from public, anon, authenticated;
grant execute on function public.rev_precios_pendientes(int, int), public.rev_precios_avance(bigint) to service_role;
