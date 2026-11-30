-- Marketing: historial de los precios cambiados en Tienda Nube desde la plataforma (una fila por variante).
-- Lo escribe la función marketing-api (service_role); las pantallas solo lo leen. Sirve para saber quién cambió qué y para deshacer.
create table if not exists mkt_precio_cambios (
  id bigint generated always as identity primary key,
  lote uuid not null,                              -- todo lo que se confirmó junto
  creado_at timestamptz not null default now(),
  usuario uuid,
  usuario_nombre text,
  estrategia_id bigint,                            -- sin referencia: el historial queda aunque se borre la estrategia
  estrategia_nombre text,
  product_id bigint not null,
  producto text,
  variant_id bigint not null,
  variante text,
  sku text,
  costo numeric,
  precio_antes numeric,
  promo_antes numeric,
  precio_despues numeric,
  promo_despues numeric,
  estado text not null default 'pendiente' check (estado in ('pendiente', 'aplicado', 'error', 'deshecho', 'no_deshecho')),
  detalle text,
  deshecho_por text,
  deshecho_at timestamptz
);
create index if not exists mkt_precio_cambios_lote on mkt_precio_cambios (lote, estado);
create index if not exists mkt_precio_cambios_producto on mkt_precio_cambios (product_id, creado_at desc);
create index if not exists mkt_precio_cambios_fecha on mkt_precio_cambios (creado_at desc);

alter table mkt_precio_cambios enable row level security;
drop policy if exists mkt_precio_cambios_lectura on mkt_precio_cambios;
create policy mkt_precio_cambios_lectura on mkt_precio_cambios for select to authenticated using (mkt_rol() is not null);
revoke all on mkt_precio_cambios from anon, authenticated;
grant select on mkt_precio_cambios to authenticated;
grant select, insert, update on mkt_precio_cambios to service_role;

-- Un renglón por cambio confirmado, para la lista "Últimos cambios en la tienda".
create or replace function mkt_precio_lotes()
returns table (lote uuid, creado_at timestamptz, usuario_nombre text, estrategia_nombre text, productos bigint,
               aplicados bigint, con_error bigint, deshechos bigint, sin_deshacer bigint)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if mkt_rol() is null then raise exception 'Sin permiso'; end if;
  return query
  select c.lote, min(c.creado_at), min(c.usuario_nombre), min(c.estrategia_nombre), count(distinct c.product_id)::bigint,
         count(*) filter (where c.estado = 'aplicado')::bigint, count(*) filter (where c.estado in ('error', 'pendiente'))::bigint,
         count(*) filter (where c.estado = 'deshecho')::bigint, count(*) filter (where c.estado = 'no_deshecho')::bigint
  from mkt_precio_cambios c
  group by c.lote
  order by min(c.creado_at) desc
  limit 30;
end $$;
revoke execute on function mkt_precio_lotes() from public, anon;
grant execute on function mkt_precio_lotes() to authenticated;
