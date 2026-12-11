-- Panel «Precios bajos» más rápido (10/12/2026): se recalcula solo lo que cambió.
--   huella      = resumen de lo que alimenta la cuenta (precio, promoción, Pret, costo, envío gratis, medidas…).
--   completo_at = último cálculo completo (con cargos y envío consultados a Mercado Libre).
-- La corrida de cada minuto revisa cada publicación cada 4 h: si la huella no cambió y el cálculo completo tiene menos
-- de 24 h, solo actualiza calculado_at. Las filas viejas (sin huella) se recalculan completas una vez.
alter table public.rev_precios_analisis
  add column if not exists huella text,
  add column if not exists completo_at timestamptz;

-- La corrida de cada minuto también despierta a la función cuando hay publicaciones sin revisar hace más de 4 h (antes 12).
select cron.alter_job(
  (select jobid from cron.job where jobname = 'rev-publicar-minuto'),
  command := $cmd$
  select public.disparar_rev_funcion('rev-publicar')
  where exists (select 1 from public.rev_publicar_cola where estado in ('pendiente', 'procesando'))
     or exists (select 1 from public.rev_precios_pendientes(4, 1))
$cmd$);
