-- La sincronización de stock de Tienda Nube (rev-tn/sync) corre en São Paulo (16/12/2026): disparada desde la base
-- corría en Canadá (región del proyecto) y la app de Tienda Nube solo acepta pedidos de Estados Unidos y Brasil
-- ("IP address 15.222.22.9 is not allowed for this app"). Las demás funciones no cambian.
create or replace function public.disparar_rev_funcion(p_nombre text)
 returns bigint
 language plpgsql
 security definer
 set search_path to 'public', 'extensions', 'vault'
as $function$
declare tok text; req bigint;
begin
  if p_nombre not in ('rev-sync', 'rev-vincular', 'rev-ordenes', 'rev-conciliar', 'rev-publicar', 'rev-catalogo', 'rev-recibido', 'rev-tn/sync') then
    raise exception 'Función no permitida: %', p_nombre;
  end if;
  select decrypted_secret into tok from vault.decrypted_secrets where name = 'rev_sync_token' limit 1;
  if tok is null then raise exception 'Falta el secreto rev_sync_token en Vault'; end if;
  select net.http_post(
    url := 'https://fvkbclkofsggbvwcxipa.supabase.co/functions/v1/' || p_nombre || '?t=' || tok,
    headers := jsonb_build_object('Content-Type', 'application/json')
               || case when p_nombre like 'rev-tn/%' then jsonb_build_object('x-region', 'sa-east-1') else '{}'::jsonb end,
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  ) into req;
  return req;
end $function$;
