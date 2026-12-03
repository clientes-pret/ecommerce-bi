-- «Mi cuenta» de revendedores: lo recibido de Mercado Libre por cada venta (pedido del usuario, 3/12/2026).
-- Lo llena la función rev-recibido cada 10 minutos. No cambia ningún importe de lo que se cobra.

alter table public.rev_ordenes add column if not exists recibido_ml    numeric;     -- neto acreditado por MercadoPago (parte de esta línea)
alter table public.rev_ordenes add column if not exists recibido_ml_at timestamptz; -- última vez que se consultó

-- Mismo alcance que rev_ventas: cada revendedor lo suyo; admin/dueño, todo o el que elija.
create or replace function public.rev_recibido_ml(p_revendedor bigint default null)
returns table (id bigint, recibido_ml numeric)
language sql stable security definer set search_path = public as $$
  select o.id, o.recibido_ml
  from public.rev_ordenes o
  where o.recibido_ml is not null
    and (o.revendedor_id = public.rev_mi_id()
         or (public.rev_es_admin() and (p_revendedor is null or o.revendedor_id = p_revendedor)))
  order by o.id desc
$$;
revoke all on function public.rev_recibido_ml(bigint) from public, anon;
grant execute on function public.rev_recibido_ml(bigint) to authenticated;

create or replace function public.disparar_rev_funcion(p_nombre text) returns bigint
language plpgsql security definer set search_path to 'public', 'extensions', 'vault' as $function$
declare tok text; req bigint;
begin
  if p_nombre not in ('rev-sync', 'rev-vincular', 'rev-ordenes', 'rev-conciliar', 'rev-publicar', 'rev-catalogo', 'rev-recibido') then
    raise exception 'Función no permitida: %', p_nombre;
  end if;
  select decrypted_secret into tok from vault.decrypted_secrets where name = 'rev_sync_token' limit 1;
  if tok is null then raise exception 'Falta el secreto rev_sync_token en Vault'; end if;
  select net.http_post(
    url := 'https://fvkbclkofsggbvwcxipa.supabase.co/functions/v1/' || p_nombre || '?t=' || tok,
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  ) into req;
  return req;
end $function$;
revoke all on function public.disparar_rev_funcion(text) from public, anon, authenticated;

select cron.unschedule('rev-recibido-10min') where exists (select 1 from cron.job where jobname = 'rev-recibido-10min');
select cron.schedule('rev-recibido-10min', '3-59/10 * * * *', $$select public.disparar_rev_funcion('rev-recibido')$$);
