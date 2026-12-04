-- Horarios de Reposición desde la base (el cron de GitHub arranca con horas de retraso).
-- Aplicar recién con reposicion-api desplegada y full_stock.yml en master.

create or replace function public.disparar_repo_stock_vivo() returns bigint
language plpgsql security definer set search_path = public, extensions, vault as $$
declare tok text; req bigint;
begin
  select decrypted_secret into tok from vault.decrypted_secrets where name = 'rev_sync_token' limit 1;
  if tok is null then raise exception 'Falta el secreto rev_sync_token en Vault'; end if;
  select net.http_post(
    url := 'https://fvkbclkofsggbvwcxipa.supabase.co/functions/v1/reposicion-api/stock/cron?t=' || tok,
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 140000
  ) into req;
  return req;
end $$;
revoke all on function public.disparar_repo_stock_vivo() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job
 where jobname in ('repo-stock-vivo', 'repo-full-vivo', 'repo-daily-stock', 'repo-weekly-calc');
-- Depósito cada 10 minutos.
select cron.schedule('repo-stock-vivo', '*/10 * * * *', $$select public.disparar_repo_stock_vivo()$$);
-- Full cada hora.
select cron.schedule('repo-full-vivo', '20 * * * *', $$select public.disparar_github_workflow('full_stock.yml')$$);
-- Foto diaria 04:30 y cálculo 05:15 de Argentina (UTC-3).
select cron.schedule('repo-daily-stock', '30 7 * * *', $$select public.disparar_github_workflow('daily_stock.yml')$$);
select cron.schedule('repo-weekly-calc', '15 8 * * *', $$select public.disparar_github_workflow('weekly_calc.yml')$$);
