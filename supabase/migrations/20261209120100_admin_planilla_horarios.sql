-- Horarios de la planilla de administración → Agenda de pagos: 7:10, 12:10, 15:10 y 19:10 de Argentina (UTC-3),
-- diez minutos después de la de cuenta corriente. Aplicar recién cuando admin_planilla.yml está en master, el secreto
-- ADMIN_PLANILLA_ID cargado y la primera corrida revisada.
select cron.unschedule(jobid) from cron.job where jobname like 'admin-planilla-%';
select cron.schedule('admin-planilla-0710', '10 10 * * *', $$select public.disparar_github_workflow('admin_planilla.yml')$$);
select cron.schedule('admin-planilla-1210', '10 15 * * *', $$select public.disparar_github_workflow('admin_planilla.yml')$$);
select cron.schedule('admin-planilla-1510', '10 18 * * *', $$select public.disparar_github_workflow('admin_planilla.yml')$$);
select cron.schedule('admin-planilla-1910', '10 22 * * *', $$select public.disparar_github_workflow('admin_planilla.yml')$$);
