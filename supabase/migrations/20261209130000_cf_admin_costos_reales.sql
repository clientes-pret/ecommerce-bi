-- Costos que se repiten: el mes toma lo pagado según la planilla de administración (9/12/2026, pedido del usuario:
-- Zeta de noviembre figuraba con la estimación de $7,5 M en Costos y P&L aunque se pagaron $10,86 M).
-- Para cada mes ya cargado en cc_costos (hasta el mes en curso, en pesos) de un costo que se repite, si la planilla
-- trae pagos con ese recurrente_id en ese mes (pagados o pendientes), el monto pasa a ser su suma. La estimación queda
-- en monto_estimado; si después la planilla deja de traer ese pago, el mes vuelve a la estimación.

alter table public.cc_costos add column if not exists monto_estimado numeric;
comment on column public.cc_costos.monto_estimado is
  'Monto del costo que se repite antes de reemplazarlo por lo pagado según la planilla de administración (cf_admin_costos_reales). Null = no se reemplazó.';

create or replace function public.cf_admin_costos_reales()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $$
declare n1 int; n2 int;
begin
  with pagos as (
    select recurrente_id, date_trunc('month', fecha)::date periodo, sum(monto) monto
    from cf_compromisos
    where origen = 'admin' and recurrente_id is not null and estado in ('pagado', 'pendiente')
    group by 1, 2
  )
  update cc_costos c
     set monto_estimado = coalesce(c.monto_estimado, c.monto), monto = p.monto
    from pagos p
   where c.recurrente_id = p.recurrente_id and c.periodo = p.periodo and c.moneda = 'ARS'
     and c.periodo <= date_trunc('month', now() at time zone 'America/Argentina/Buenos_Aires')::date
     and c.monto is distinct from p.monto;
  get diagnostics n1 = row_count;

  update cc_costos c set monto = c.monto_estimado, monto_estimado = null
   where c.monto_estimado is not null
     and not exists (select 1 from cf_compromisos k
                      where k.origen = 'admin' and k.recurrente_id = c.recurrente_id
                        and k.estado in ('pagado', 'pendiente') and date_trunc('month', k.fecha)::date = c.periodo);
  get diagnostics n2 = row_count;
  return n1 + n2;
end $$;

revoke all on function public.cf_admin_costos_reales() from public, anon, authenticated;
grant execute on function public.cf_admin_costos_reales() to service_role;

-- Lo corre también cada aplicación de la planilla.
create or replace function public.cf_admin_aplicar(p jsonb)
 returns bigint
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare corrida_id bigint;
begin
  insert into cf_compromisos (fecha, proveedor_id, beneficiario, imputacion, medio, banco, monto, estado, estado_fecha,
                              nota, origen, clave_origen, recurrente_id, creado_por)
  select x.fecha, x.proveedor_id, x.beneficiario, x.imputacion, x.medio, x.banco, x.monto, x.estado, x.estado_fecha,
         x.nota, 'admin', x.clave_origen, x.recurrente_id, null
  from jsonb_to_recordset(coalesce(p->'insertar', '[]')) as x(fecha date, proveedor_id bigint, beneficiario text,
       imputacion text, medio text, banco text, monto numeric, estado text, estado_fecha date, nota text,
       clave_origen text, recurrente_id bigint);

  update cf_compromisos c set fecha = x.fecha, proveedor_id = coalesce(c.proveedor_id, x.proveedor_id),
         beneficiario = x.beneficiario, imputacion = x.imputacion, medio = x.medio, banco = x.banco, monto = x.monto,
         estado = x.estado, estado_fecha = x.estado_fecha, nota = x.nota, origen = 'admin',
         clave_origen = x.clave_origen, recurrente_id = x.recurrente_id
  from jsonb_to_recordset(coalesce(p->'actualizar', '[]')) as x(id bigint, fecha date, proveedor_id bigint,
       beneficiario text, imputacion text, medio text, banco text, monto numeric, estado text, estado_fecha date,
       nota text, clave_origen text, recurrente_id bigint)
  where c.id = x.id;

  update cf_compromisos set estado = 'anulado', estado_fecha = (now() at time zone 'America/Argentina/Buenos_Aires')::date,
         nota = left(coalesce(nota || ' · ', '') || 'Ya no está en la planilla de administración', 500)
  where origen = 'admin' and id in (select (v)::bigint from jsonb_array_elements_text(coalesce(p->'anular', '[]')) v);

  perform cf_admin_costos_reales();

  insert into cf_admin_corridas (estado, nuevas, reconocidas, corregidas, anuladas, sin_reconocer, avisos)
  values ('ok', (p->'corrida'->>'nuevas')::int, (p->'corrida'->>'reconocidas')::int, (p->'corrida'->>'corregidas')::int,
          (p->'corrida'->>'anuladas')::int, (p->'corrida'->>'sin_reconocer')::int, p->'corrida'->'avisos')
  returning id into corrida_id;
  return corrida_id;
end $function$;
