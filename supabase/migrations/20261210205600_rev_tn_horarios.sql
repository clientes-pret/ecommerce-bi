-- Horario del stock hacia Tienda Nube (aplicar DESPUÉS de deployar rev-tn). Corre 2 minutos después de rev-sync, y solo
-- despierta la función si hay alguna variante en vivo cuyo stock cambió: con el stock quieto no hace ninguna llamada.
select cron.schedule('rev-tn-stock-5min', '2-59/5 * * * *', $$
  select public.disparar_rev_funcion('rev-tn/sync')
  where exists (select 1 from public.rev_tn_stock_pendiente() where en_vivo)
$$);
