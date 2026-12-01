-- Horarios de la sincronización de la planilla de cuenta corriente: 7:00, 12:00, 15:00 y 19:00 de Argentina (UTC-3).
-- Se disparan desde la base porque el cron de GitHub arranca con horas de retraso (ver 20261111120000).
-- Aplicar recién cuando cc_planilla.yml está en master y los secretos cargados.
select cron.unschedule(jobid) from cron.job where jobname like 'cc-planilla-%';
select cron.schedule('cc-planilla-0700', '0 10 * * *', $$select public.disparar_github_workflow('cc_planilla.yml')$$);
select cron.schedule('cc-planilla-1200', '0 15 * * *', $$select public.disparar_github_workflow('cc_planilla.yml')$$);
select cron.schedule('cc-planilla-1500', '0 18 * * *', $$select public.disparar_github_workflow('cc_planilla.yml')$$);
select cron.schedule('cc-planilla-1900', '0 22 * * *', $$select public.disparar_github_workflow('cc_planilla.yml')$$);
