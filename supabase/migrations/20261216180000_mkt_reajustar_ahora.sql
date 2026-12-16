-- Marketing: «Reajustar ahora» en Estrategias = adelantar la vuelta automática de precios para una estrategia.
-- Hace lo mismo que el reajuste de cada 5 días (tope de 10 % por vuelta, no pisa precios tocados a mano ni deshechos,
-- no toca variantes sin stock, frena si faltan visitas), pero hoy y solo para esa estrategia.
--
-- La pantalla llama a mkt_reajustar_ahora(id): deja un pedido en mkt_precio_auto_pedidos y dispara el workflow
-- mkt_precio_auto.yml con pedidos=true. El job (reposicion/mkt_precio_auto.ts --pedidos) atiende TODOS los pedidos
-- pendientes, así no importa si GitHub descarta una corrida en cola, y anota en cada pedido cómo terminó.
-- El token de GitHub es el mismo de Vault que usan los horarios (github_dispatch_token).

create table if not exists mkt_precio_auto_pedidos (
  id bigint generated always as identity primary key,
  estrategia_id bigint not null references mkt_estrategias(id) on delete cascade,
  pedido_por uuid,
  pedido_nombre text,
  pedido_at timestamptz not null default now(),
  estado text not null default 'pedido' check (estado in ('pedido', 'corriendo', 'listo', 'frenado', 'error')),
  detalle text,                                   -- por qué frenó o falló
  resumen jsonb,                                  -- {cambiados, escalonados, iguales, a_mano, sin_calcular, errores}
  lote uuid,                                      -- el de mkt_precio_cambios (para «Deshacer» en el historial)
  terminado_at timestamptz
);
create index if not exists mkt_precio_auto_pedidos_estado on mkt_precio_auto_pedidos (estado, id);
create index if not exists mkt_precio_auto_pedidos_estrategia on mkt_precio_auto_pedidos (estrategia_id, id desc);

alter table mkt_precio_auto_pedidos enable row level security;
revoke all on mkt_precio_auto_pedidos from anon, authenticated;
grant select, insert, update on mkt_precio_auto_pedidos to service_role;

create or replace function public.mkt_reajustar_ahora(p_estrategia bigint)
returns bigint
language plpgsql security definer set search_path = public, extensions, vault as $$
declare
  tok text;
  nuevo bigint;
  nombre text;
begin
  if mkt_rol() is null then raise exception 'Sin permiso'; end if;
  if not exists (select 1 from mkt_estrategias where id = p_estrategia) then raise exception 'Esa estrategia ya no existe.'; end if;
  if not exists (select 1 from mkt_estrategia_productos where estrategia_id = p_estrategia) then
    raise exception 'La estrategia no tiene productos asignados.';
  end if;
  -- Un pedido a la vez por estrategia (si quedó trabado más de 30 min, se puede volver a pedir).
  if exists (select 1 from mkt_precio_auto_pedidos where estrategia_id = p_estrategia and estado in ('pedido', 'corriendo')
             and pedido_at > now() - interval '30 minutes') then
    raise exception 'Ya hay un reajuste pedido para esta estrategia: esperá a que termine.';
  end if;
  select decrypted_secret into tok from vault.decrypted_secrets where name = 'github_dispatch_token' limit 1;
  if tok is null then raise exception 'Falta el permiso de GitHub para disparar el reajuste.'; end if;

  -- Lo trabado de antes se da por perdido, así el job no lo atiende tarde.
  update mkt_precio_auto_pedidos set estado = 'error', detalle = 'No arrancó a tiempo.', terminado_at = now()
   where estrategia_id = p_estrategia and estado in ('pedido', 'corriendo');

  select p.nombre into nombre from cc_perfiles p where p.id = auth.uid();
  insert into mkt_precio_auto_pedidos (estrategia_id, pedido_por, pedido_nombre)
  values (p_estrategia, auth.uid(), nombre) returning id into nuevo;

  perform net.http_post(
    url := 'https://api.github.com/repos/clientes-pret/ecommerce-bi/actions/workflows/mkt_precio_auto.yml/dispatches',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || tok,
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'supabase-pg-cron',
      'Content-Type', 'application/json'),
    body := '{"ref":"master","inputs":{"pedidos":"true"}}'::jsonb);
  return nuevo;
end $$;
revoke all on function public.mkt_reajustar_ahora(bigint) from public, anon;
grant execute on function public.mkt_reajustar_ahora(bigint) to authenticated;

-- El último pedido de cada estrategia, para mostrar en la pantalla cómo va.
create or replace function public.mkt_reajustes_ahora()
returns table (estrategia_id bigint, id bigint, pedido_nombre text, pedido_at timestamptz, estado text, detalle text,
               resumen jsonb, lote uuid, terminado_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if mkt_rol() is null then raise exception 'Sin permiso'; end if;
  return query
  select distinct on (p.estrategia_id) p.estrategia_id, p.id, p.pedido_nombre, p.pedido_at, p.estado, p.detalle, p.resumen, p.lote, p.terminado_at
  from mkt_precio_auto_pedidos p
  where p.pedido_at > now() - interval '7 days'
  order by p.estrategia_id, p.id desc;
end $$;
revoke all on function public.mkt_reajustes_ahora() from public, anon;
grant execute on function public.mkt_reajustes_ahora() to authenticated;
