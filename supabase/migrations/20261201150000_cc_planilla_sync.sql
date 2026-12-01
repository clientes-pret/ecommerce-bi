-- Sincronización de la planilla de cuenta corriente de proveedores (reposicion/cc_planilla_sync.py).
-- cc_planilla_corridas: qué pasó en cada actualización (lo muestra Cuenta corriente).
-- cc_planilla_cambios: versión anterior de cada fila tocada, para poder deshacer una corrida.
-- cc_planilla_alias: un proveedor escrito de dos formas en la planilla se carga con un solo nombre.

create table if not exists cc_planilla_corridas (
  id bigint generated always as identity primary key,
  creado_at timestamptz not null default now(),
  estado text not null check (estado in ('ok','sin_cambios','frenada','error','deshecha','prueba')),
  mensaje text,
  nuevas int not null default 0,
  corregidas int not null default 0,
  borradas int not null default 0,
  saldo_planilla numeric(18,2),
  avisos jsonb not null default '[]'
);

create table if not exists cc_planilla_cambios (
  id bigint generated always as identity primary key,
  corrida_id bigint not null references cc_planilla_corridas(id) on delete cascade,
  accion text not null check (accion in ('alta','correccion','baja')),
  movimiento_id bigint not null,
  antes jsonb,
  despues jsonb
);
create index if not exists cc_planilla_cambios_idx on cc_planilla_cambios(corrida_id);

create table if not exists cc_planilla_alias (
  nombre_planilla text primary key,
  proveedor text not null
);

alter table cc_planilla_corridas enable row level security;
alter table cc_planilla_cambios enable row level security;
alter table cc_planilla_alias enable row level security;
revoke all on cc_planilla_corridas, cc_planilla_cambios, cc_planilla_alias from anon, authenticated;
grant select on cc_planilla_corridas to authenticated;
grant all on cc_planilla_corridas, cc_planilla_cambios, cc_planilla_alias to service_role;
drop policy if exists planilla_corridas_read on cc_planilla_corridas;
create policy planilla_corridas_read on cc_planilla_corridas for select to authenticated using (cc_rol() in ('admin','dueno'));

-- Aplica una corrida entera o nada. Solo la llama el job (clave de servicio).
create or replace function cc_planilla_aplicar(p jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  corrida bigint;
  c jsonb;
  prov bigint;
  vieja jsonb;
  nueva cc_movimientos;
  h record;
begin
  -- nadie escribe movimientos mientras se aplica
  lock table cc_movimientos in share row exclusive mode;
  select count(*) as n, coalesce(sum(ingreso), 0) as ingreso, coalesce(sum(pago), 0) as pago, coalesce(max(id), 0) as max_id
    into h from cc_movimientos;
  if h.n <> (p->'huella'->>'n')::bigint or h.ingreso <> (p->'huella'->>'ingreso')::numeric
     or h.pago <> (p->'huella'->>'pago')::numeric or h.max_id <> (p->'huella'->>'max_id')::bigint then
    raise exception 'Los movimientos cambiaron mientras se calculaba: se reintenta en la próxima actualización';
  end if;

  insert into cc_planilla_corridas (estado, nuevas, corregidas, borradas, saldo_planilla, avisos)
  values ('ok', jsonb_array_length(p->'insertar'), jsonb_array_length(p->'actualizar'), jsonb_array_length(p->'borrar'),
          (p->>'saldo_planilla')::numeric, coalesce(p->'avisos', '[]'))
  returning id into corrida;

  insert into cc_proveedores (nombre, grupo)
  select x->>'nombre', x->>'grupo' from jsonb_array_elements(p->'proveedores') x
  on conflict (nombre) do nothing;
  update cc_proveedores set activo = true
   where nombre in (select jsonb_array_elements_text(p->'reactivar'));

  for c in select * from jsonb_array_elements(p->'borrar') loop
    delete from cc_movimientos m where m.id = (c#>>'{}')::bigint and m.origen = 'planilla' returning to_jsonb(m) into vieja;
    if vieja is null then raise exception 'No se encontró un movimiento a borrar'; end if;
    insert into cc_planilla_cambios (corrida_id, accion, movimiento_id, antes) values (corrida, 'baja', (vieja->>'id')::bigint, vieja);
  end loop;

  for c in select * from jsonb_array_elements(p->'actualizar') loop
    select id into strict prov from cc_proveedores where nombre = c->>'proveedor';
    select to_jsonb(m) into vieja from cc_movimientos m where m.id = (c->>'id')::bigint and m.origen = 'planilla';
    if vieja is null then raise exception 'No se encontró un movimiento a corregir'; end if;
    update cc_movimientos set proveedor_id = prov, fecha = (c->>'fecha')::date, tipo = c->>'tipo', detalle = c->>'detalle',
      numero = c->>'numero', ingreso = (c->>'ingreso')::numeric, pago = (c->>'pago')::numeric,
      orden_original = (c->>'orden_original')::int
     where id = (c->>'id')::bigint returning * into nueva;
    insert into cc_planilla_cambios (corrida_id, accion, movimiento_id, antes, despues)
    values (corrida, 'correccion', nueva.id, vieja, to_jsonb(nueva));
  end loop;

  for c in select * from jsonb_array_elements(p->'insertar') loop
    select id into strict prov from cc_proveedores where nombre = c->>'proveedor';
    insert into cc_movimientos (proveedor_id, fecha, tipo, detalle, numero, ingreso, pago, medio_pago, origen, orden_original)
    values (prov, (c->>'fecha')::date, c->>'tipo', c->>'detalle', c->>'numero', (c->>'ingreso')::numeric,
            (c->>'pago')::numeric, c->>'medio_pago', 'planilla', (c->>'orden_original')::int)
    returning * into nueva;
    insert into cc_planilla_cambios (corrida_id, accion, movimiento_id, despues) values (corrida, 'alta', nueva.id, to_jsonb(nueva));
  end loop;

  return corrida;
end $$;

-- Vuelve atrás una corrida (la más nueva primero). Uso: select cc_planilla_deshacer(<id>);
create or replace function cc_planilla_deshacer(p_corrida bigint) returns void
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  if not exists (select 1 from cc_planilla_corridas where id = p_corrida and estado = 'ok') then
    raise exception 'Esa corrida no tiene cambios para deshacer';
  end if;
  if exists (select 1 from cc_planilla_corridas where id > p_corrida and estado = 'ok') then
    raise exception 'Primero hay que deshacer las corridas más nuevas';
  end if;
  lock table cc_movimientos in share row exclusive mode;
  for r in select * from cc_planilla_cambios where corrida_id = p_corrida order by id desc loop
    if r.accion = 'alta' then
      delete from cc_movimientos where id = r.movimiento_id and origen = 'planilla';
    elsif r.accion = 'baja' then
      insert into cc_movimientos overriding system value select * from jsonb_populate_record(null::cc_movimientos, r.antes);
    else
      -- solo se devuelven las columnas que vienen de la planilla: lo anotado después en el panel se conserva
      update cc_movimientos m set proveedor_id = a.proveedor_id, fecha = a.fecha, tipo = a.tipo, detalle = a.detalle,
        numero = a.numero, ingreso = a.ingreso, pago = a.pago, orden_original = a.orden_original
        from jsonb_populate_record(null::cc_movimientos, r.antes) a where m.id = r.movimiento_id;
    end if;
  end loop;
  update cc_planilla_corridas set estado = 'deshecha' where id = p_corrida;
end $$;

revoke all on function cc_planilla_aplicar(jsonb), cc_planilla_deshacer(bigint) from public, anon, authenticated;
grant execute on function cc_planilla_aplicar(jsonb), cc_planilla_deshacer(bigint) to service_role;
