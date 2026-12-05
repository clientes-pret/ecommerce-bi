-- Sincronización de paquetes de Logística desde la base. Aplicar recién con logistica-sync desplegada.

create or replace function public.disparar_logistica_sync() returns bigint
language plpgsql security definer set search_path = public, extensions, vault as $$
declare tok text; req bigint;
begin
  select decrypted_secret into tok from vault.decrypted_secrets where name = 'rev_sync_token' limit 1;
  if tok is null then raise exception 'Falta el secreto rev_sync_token en Vault'; end if;
  select net.http_post(
    url := 'https://fvkbclkofsggbvwcxipa.supabase.co/functions/v1/logistica-sync?t=' || tok,
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 140000
  ) into req;
  return req;
end $$;
revoke all on function public.disparar_logistica_sync() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'logistica-sync';
-- Cada 15 minutos, de 08:00 a 19:45 de Argentina.
select cron.schedule('logistica-sync', '*/15 11-22 * * *', $$select public.disparar_logistica_sync()$$);
