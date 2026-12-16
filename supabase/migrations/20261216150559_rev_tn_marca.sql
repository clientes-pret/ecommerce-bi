-- "Tu marca" en Mi Tienda Nube (16/12/2026, pedido para Majane Home): como en Mercado Libre, el revendedor publica los
-- productos de Pret a Home con su marca. Se guarda por tienda conectada; null = con la marca de Pret.
alter table public.rev_tn_tiendas add column if not exists marca text;

drop function if exists public.rev_tn_mi_tienda();
create function public.rev_tn_mi_tienda()
returns table (store_id bigint, nombre text, url text, estado text, sincroniza boolean, conectado_at timestamptz, vinculadas integer, marca text)
language sql stable security definer set search_path = public as $$
  select t.store_id, t.nombre, t.url, t.estado, t.sincroniza, t.conectado_at,
         (select count(*)::int from public.rev_tn_publicaciones p where p.store_id = t.store_id),
         t.marca
  from public.rev_tn_tiendas t
  where t.revendedor_id = public.rev_mi_id()
  order by t.id
$$;
revoke all on function public.rev_tn_mi_tienda() from public, anon;
grant execute on function public.rev_tn_mi_tienda() to authenticated;
