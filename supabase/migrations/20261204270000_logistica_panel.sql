-- Logística, etapa 2: lo que usa el panel (zonas, asignación por chofer y corrección de ubicación).
-- Todas las funciones exigen dueño o administrador.

-- Un parámetro sin definir (tarifa base, metas) se guarda vacío desde el panel.
alter table public.logistica_config alter column valor drop not null;

-- ── Zonas: barrios y códigos postales ───────────────────────────────────────
create or replace function public.logistica_normalizar(p text) returns text
language sql immutable as $$
  select nullif(trim(regexp_replace(lower(translate(coalesce(p, ''), 'ÁÀÄÂÉÈËÊÍÌÏÎÓÒÖÔÚÙÜÛÑáàäâéèëêíìïîóòöôúùüûñ', 'AAAAEEEEIIIIOOOOUUUUNaaaaeeeeiiiioooouuuun')), '\s+', ' ', 'g')), '')
$$;

create or replace function public.logistica_localidad_limpia() returns trigger
language plpgsql set search_path = public as $$
begin
  new.nombre := logistica_normalizar(new.nombre);
  new.cp := nullif(trim(new.cp), '');
  if new.cp is not null and new.cp !~ '^\d{4}$' then raise exception 'El código postal tiene que ser de 4 números'; end if;
  return new;
end $$;
drop trigger if exists logistica_localidad_limpia on public.logistica_localidades;
create trigger logistica_localidad_limpia before insert or update on public.logistica_localidades
  for each row execute function public.logistica_localidad_limpia();

-- Al cambiar barrios o códigos postales se vuelve a calcular la zona de lo pendiente. Manda el barrio sobre el CP.
create or replace function public.logistica_rezonificar() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update logistica_paquetes p set zona_id = coalesce(
      (select l.zona_id from logistica_localidades l where l.nombre = logistica_normalizar(p.barrio)),
      (select l.zona_id from logistica_localidades l where l.cp = p.cp))
   where p.estado in ('listo','asignado','fallido');
  -- Los recorridos que todavía no salieron toman la zona nueva (de ahí sale su extra).
  update logistica_visitas v set zona_id = p.zona_id, zona_nombre = coalesce(z.nombre, p.barrio, 'CP ' || p.cp)
    from logistica_salidas s, logistica_paquetes p left join logistica_zonas z on z.id = p.zona_id
   where s.id = v.salida_id and s.estado = 'armando' and v.resultado is null and p.id = v.paquete_id;
  return null;
end $$;
drop trigger if exists logistica_rezonificar on public.logistica_localidades;
create trigger logistica_rezonificar after insert or update or delete on public.logistica_localidades
  for each statement execute function public.logistica_rezonificar();

-- ── Asignación ──────────────────────────────────────────────────────────────
create or replace function public.logistica_exigir_admin() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not logistica_es_admin() then raise exception 'Sin permiso'; end if;
end $$;

-- Saca paquetes de recorridos que todavía no salieron.
create or replace function public.logistica_soltar(p_paquetes bigint[]) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  with fuera as (
    delete from logistica_visitas v using logistica_salidas s
     where s.id = v.salida_id and s.estado = 'armando' and v.resultado is null and v.paquete_id = any(p_paquetes)
    returning v.paquete_id)
  update logistica_paquetes p set estado = case when p.intentos > 0 then 'fallido' else 'listo' end
    from fuera where p.id = fuera.paquete_id;
  get diagnostics n = row_count;
  delete from logistica_salidas s where s.estado = 'armando' and not exists (select 1 from logistica_visitas v where v.salida_id = s.id);
  return n;
end $$;

create or replace function public.logistica_quitar(p_paquetes bigint[]) returns integer
language plpgsql security definer set search_path = public as $$
begin
  perform logistica_exigir_admin();
  return logistica_soltar(p_paquetes);
end $$;

-- Asigna (o reasigna) paquetes a un chofer para una fecha. Lo que ya salió a la calle no se mueve.
create or replace function public.logistica_asignar(p_paquetes bigint[], p_chofer bigint, p_fecha date) returns integer
language plpgsql security definer set search_path = public as $$
declare v_salida bigint; v_ids bigint[]; v_orden integer;
begin
  perform logistica_exigir_admin();
  if p_fecha is null or p_fecha < (now() at time zone 'America/Argentina/Buenos_Aires')::date then
    raise exception 'La fecha de la salida no puede ser anterior a hoy';
  end if;
  if not exists (select 1 from logistica_choferes where id = p_chofer and activo) then raise exception 'Ese chofer no está activo'; end if;
  -- Un solo armado a la vez, para que dos pantallas no creen dos salidas del mismo chofer.
  perform pg_advisory_xact_lock(hashtext('logistica_asignar'));

  select array_agg(id order by id) into v_ids from (
    select id from logistica_paquetes where id = any(p_paquetes) and estado in ('listo','asignado','fallido') and ambito <> 'fuera' for update) q;
  if v_ids is null then return 0; end if;
  perform logistica_soltar(v_ids);

  select id into v_salida from logistica_salidas where chofer_id = p_chofer and fecha = p_fecha and estado = 'armando' order by id limit 1;
  if v_salida is null then
    insert into logistica_salidas (fecha, chofer_id) values (p_fecha, p_chofer) returning id into v_salida;
  end if;
  select coalesce(max(orden), 0) into v_orden from logistica_visitas where salida_id = v_salida;

  insert into logistica_visitas (salida_id, paquete_id, orden, intento, zona_id, zona_nombre)
  select v_salida, p.id, v_orden + row_number() over (order by p.id), p.intentos + 1, p.zona_id, coalesce(z.nombre, p.barrio, 'CP ' || p.cp)
    from logistica_paquetes p left join logistica_zonas z on z.id = p.zona_id
   where p.id = any(v_ids) and p.estado in ('listo','fallido');
  update logistica_paquetes p set estado = 'asignado'
   where p.id = any(v_ids) and exists (select 1 from logistica_visitas v where v.paquete_id = p.id and v.salida_id = v_salida);
  return (select count(*)::integer from logistica_visitas where salida_id = v_salida and paquete_id = any(v_ids));
end $$;

-- Extra de una salida: se cobra una sola vez. Con varias zonas con extra, según el parámetro: el mayor, o la suma.
create or replace function public.logistica_extra_salida(p_salida bigint) returns numeric
language sql stable security definer set search_path = public as $$
  with z as (
    select distinct v.zona_id, lz.extra from logistica_visitas v join logistica_zonas lz on lz.id = v.zona_id
     where v.salida_id = p_salida)
  select coalesce(case when (select valor #>> '{}' from logistica_config where clave = 'extra_multizona') = 'suma'
                       then sum(extra) else max(extra) end, 0) from z
$$;

create or replace function public.logistica_salidas_del_dia(p_fecha date)
returns table (salida_id bigint, chofer_id bigint, chofer text, estado text, paquetes integer, zonas text[], extra numeric)
language plpgsql stable security definer set search_path = public as $$
begin
  perform logistica_exigir_admin();
  return query
    select s.id, c.id, c.nombre, s.estado, count(v.id)::integer,
           array_remove(array_agg(distinct v.zona_nombre), null),
           case when s.estado = 'armando' then logistica_extra_salida(s.id) else s.extra_aplicado end
      from logistica_salidas s join logistica_choferes c on c.id = s.chofer_id
      left join logistica_visitas v on v.salida_id = s.id
     where s.fecha = p_fecha
     group by s.id, c.id, c.nombre, s.estado, s.extra_aplicado
     order by c.nombre, s.id;
end $$;

-- ── Corregir a mano la ubicación de un paquete ──────────────────────────────
create or replace function public.logistica_ubicar(p_paquete bigint, p_lat double precision, p_lng double precision) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform logistica_exigir_admin();
  if p_lat is null or p_lng is null or p_lat not between -35.8 and -33.8 or p_lng not between -59.8 and -57.5 then
    raise exception 'Ese punto está fuera de Buenos Aires';
  end if;
  update logistica_paquete_datos set lat = p_lat, lng = p_lng, geo_fuente = 'manual', actualizado_at = now() where paquete_id = p_paquete;
  if not found then raise exception 'Ese paquete no tiene datos de entrega'; end if;
end $$;

revoke all on function public.logistica_exigir_admin(), public.logistica_soltar(bigint[]), public.logistica_extra_salida(bigint),
  public.logistica_rezonificar(), public.logistica_localidad_limpia(),
  public.logistica_quitar(bigint[]), public.logistica_asignar(bigint[], bigint, date), public.logistica_salidas_del_dia(date),
  public.logistica_ubicar(bigint, double precision, double precision)
  from public, anon, authenticated;
grant execute on function public.logistica_quitar(bigint[]), public.logistica_asignar(bigint[], bigint, date),
  public.logistica_salidas_del_dia(date), public.logistica_ubicar(bigint, double precision, double precision)
  to authenticated;

-- ── Limpieza: un recorrido armado que nunca salió no puede retener datos para siempre ──
create or replace function public.logistica_liberar_viejas() returns integer
language plpgsql security definer set search_path = public as $$
begin
  return logistica_soltar(coalesce((select array_agg(v.paquete_id) from logistica_visitas v join logistica_salidas s on s.id = v.salida_id
    where s.estado = 'armando' and v.resultado is null and s.fecha < (now() at time zone 'America/Argentina/Buenos_Aires')::date - 2), '{}'));
end $$;
revoke all on function public.logistica_liberar_viejas() from public, anon, authenticated;
select cron.unschedule(jobid) from cron.job where jobname = 'logistica-liberar';
-- 03:30 de Argentina, antes de la limpieza.
select cron.schedule('logistica-liberar', '30 6 * * *', $$select public.logistica_liberar_viejas()$$);
