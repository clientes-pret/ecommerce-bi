-- Horario del stock hacia Tienda Nube y reintento de ventas (aplicar DESPUÉS de deployar rev-tn y de 20261214161026). Corre 2 minutos después de rev-sync, y solo
-- despierta la función si hay alguna variante en vivo cuyo stock cambió: con el stock quieto no hace ninguna llamada.
select cron.schedule('rev-tn-stock-5min', '2-59/5 * * * *', $$
  select public.disparar_rev_funcion('rev-tn/sync')
  where exists (select 1 from public.rev_tn_stock_pendiente() where en_vivo)
     -- o una venta de Tienda Nube que falló y hay que reintentar (fase 3, 14/12/2026)
     or exists (select 1 from public.rev_tn_avisos where procesado_at is null and intentos < 5 and recibido_at < now() - interval '1 minute')
$$);
