-- Planilla de administración → Agenda de pagos (cf_compromisos). La sincroniza reposicion/admin_planilla_sync.py
-- (workflow admin_planilla.yml), que solo lee la planilla. Reglas en reposicion/admin_planilla_core.py.
--   origen 'admin'       = fila que sigue a la planilla de administración (clave_origen 'admin|fecha|nombre|monto|n').
--   estado 'sin_fecha'   = en la planilla con fecha "a definir" (1/1/2000): el Cashflow la muestra aparte.
--   imputación 'logistica' y 'publicidad' (Ninja Flex, despachante, agencias...).
--   recurrente_id        = el pago reemplaza ese mes, en el Cashflow, la estimación del costo que se repite.

alter table cf_compromisos drop constraint if exists cf_compromisos_origen_check;
alter table cf_compromisos add constraint cf_compromisos_origen_check check (origen in ('manual', 'planilla', 'admin'));
alter table cf_compromisos drop constraint if exists cf_compromisos_estado_check;
alter table cf_compromisos add constraint cf_compromisos_estado_check
  check (estado in ('pendiente', 'pagado', 'anulado', 'sin_fecha'));
alter table cf_compromisos drop constraint if exists cf_compromisos_imputacion_check;
alter table cf_compromisos add constraint cf_compromisos_imputacion_check
  check (imputacion in ('mercaderia', 'prestamo', 'impuestos', 'alquiler', 'sueldos', 'servicios', 'otro', 'logistica', 'publicidad'));
alter table cf_compromisos add column if not exists recurrente_id bigint references cc_costos_recurrentes(id) on delete set null;

create table if not exists cf_admin_corridas (
  id bigint generated always as identity primary key,
  creado_at timestamptz not null default now(),
  estado text not null,             -- ok | sin_cambios | frenada | prueba | error
  mensaje text,
  nuevas int, reconocidas int, corregidas int, anuladas int, sin_reconocer int,
  avisos jsonb,
  detalle jsonb                     -- solo en las pruebas: el plan completo, para revisarlo antes de aplicar
);
alter table cf_admin_corridas enable row level security;
revoke all on cf_admin_corridas from anon, authenticated;
grant select on cf_admin_corridas to authenticated;
grant all on cf_admin_corridas to service_role;
drop policy if exists cf_admin_corridas_read on cf_admin_corridas;
create policy cf_admin_corridas_read on cf_admin_corridas for select to authenticated using (cc_rol() in ('admin','dueno'));

-- Aplica el plan entero o nada y registra la corrida.
create or replace function cf_admin_aplicar(p jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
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

  insert into cf_admin_corridas (estado, nuevas, reconocidas, corregidas, anuladas, sin_reconocer, avisos)
  values ('ok', (p->'corrida'->>'nuevas')::int, (p->'corrida'->>'reconocidas')::int, (p->'corrida'->>'corregidas')::int,
          (p->'corrida'->>'anuladas')::int, (p->'corrida'->>'sin_reconocer')::int, p->'corrida'->'avisos')
  returning id into corrida_id;
  return corrida_id;
end $$;
revoke all on function cf_admin_aplicar(jsonb) from public, anon, authenticated;
grant execute on function cf_admin_aplicar(jsonb) to service_role;
