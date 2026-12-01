-- La corrida de cada minuto de rev-publicar (job 'rev-publicar-minuto') solo despertaba a la función cuando había
-- publicaciones en cola. El panel «Precios bajos» se calcula en esa misma corrida, así que ahora también la despierta
-- cuando hay publicaciones sin calcular o con el cálculo viejo (más de 12 horas). Aplicada el 1/12/2026 a mano.
select cron.alter_job(
  (select jobid from cron.job where jobname = 'rev-publicar-minuto'),
  command := $cmd$
  select public.disparar_rev_funcion('rev-publicar')
  where exists (select 1 from public.rev_publicar_cola where estado in ('pendiente', 'procesando'))
     or exists (select 1 from public.rev_precios_pendientes(12, 1))
$cmd$);
