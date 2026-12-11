-- «Promociones»: la corrida de cada minuto de rev-publicar solo se disparaba si había cola de publicación o precios por
-- recalcular, así que la revisión de promociones (que va dentro de esa corrida) nunca arrancaba. Se suma su condición.
select cron.alter_job(
  (select jobid from cron.job where jobname = 'rev-publicar-minuto'),
  command := $cmd$
  select public.disparar_rev_funcion('rev-publicar')
  where exists (select 1 from public.rev_publicar_cola where estado in ('pendiente', 'procesando'))
     or exists (select 1 from public.rev_precios_pendientes(4, 1))
     or exists (select 1 from public.rev_promos_pendientes(6, 1))
$cmd$
);
