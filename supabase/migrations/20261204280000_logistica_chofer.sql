-- Logística, etapa 3: lo que usa la app del chofer (retiro, recorrido, entrega, visita fallida) y las fotos.
-- El chofer no escribe ninguna tabla directo: todo pasa por estas funciones, que solo tocan lo suyo.

alter table public.logistica_salidas add column if not exists faltantes jsonb not null default '[]';  -- asignados que no escaneó: solo número de venta
insert into public.logistica_config (clave, valor, nota) values
  ('deposito', null, 'Punto desde donde salen los choferes {lat,lng}: de ahí arranca el orden del recorrido')
on conflict (clave) do nothing;

create or replace function public.logistica_hoy() returns date
language sql stable as $$ select (now() at time zone 'America/Argentina/Buenos_Aires')::date $$;

create or replace function public.logistica_param(p_clave text) returns jsonb
language sql stable security definer set search_path = public as $$
  select valor from logistica_config where clave = p_clave
$$;

create or replace function public.logistica_yo() returns bigint
language plpgsql stable security definer set search_path = public as $$
declare v bigint := logistica_mi_id();
begin
  if v is null then raise exception 'Sin permiso'; end if;
  return v;
end $$;

-- Trae la salida propia y la bloquea mientras se modifica.
create or replace function public.logistica_mi_salida(p_salida bigint) returns public.logistica_salidas
language plpgsql security definer set search_path = public as $$
declare s logistica_salidas;
begin
  select * into s from logistica_salidas where id = p_salida and chofer_id = logistica_yo() for update;
  if s.id is null then raise exception 'Ese recorrido ya no está asignado a vos. Actualizá la pantalla.'; end if;
  return s;
end $$;

-- ¿La etiqueta leída (o el número escrito a mano) es de este paquete?
create or replace function public.logistica_es_codigo(p public.logistica_paquetes, p_codigo text) returns boolean
language sql immutable as $$
  select p.codigo = trim(p_codigo) or p.orden = ltrim(trim(p_codigo), '#') or p.externo_id = trim(p_codigo) and p.canal = 'ml'
$$;

-- ── Lo que ve el chofer ─────────────────────────────────────────────────────
-- Solo los datos necesarios de sus paradas abiertas. Nunca el documento del comprador.
create or replace function public.logistica_mi_recorrido() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare yo bigint := logistica_yo(); s logistica_salidas; hoy date := logistica_hoy();
begin
  select * into s from logistica_salidas where chofer_id = yo and estado = 'en_reparto' order by fecha, id limit 1;
  if s.id is null then
    select * into s from logistica_salidas where chofer_id = yo and estado = 'armando' and fecha <= hoy order by fecha desc, id limit 1;
  end if;
  if s.id is null then
    select * into s from logistica_salidas where chofer_id = yo and estado = 'cerrada'
       and (cerrada_at at time zone 'America/Argentina/Buenos_Aires')::date = hoy order by cerrada_at desc limit 1;
  end if;
  return jsonb_build_object(
    'chofer', (select nombre from logistica_choferes where id = yo),
    'chofer_id', yo,
    'salida_hora', logistica_param('salida_hora'),
    'ventana', logistica_param('ventana_horaria'),
    'mensaje', logistica_param('mensaje_whatsapp'),
    'deposito', logistica_param('deposito'),
    'proxima', (select min(fecha) from logistica_salidas where chofer_id = yo and estado = 'armando' and fecha > hoy),
    'salida', case when s.id is null then null else jsonb_build_object('id', s.id, 'fecha', s.fecha, 'estado', s.estado) end,
    'paradas', coalesce((
      select jsonb_agg(jsonb_build_object(
          'visita', v.id, 'venta', p.orden, 'codigo', p.codigo, 'externo', case when p.canal = 'ml' then p.externo_id end,
          'canal', p.canal, 'marca', p.marca, 'zona', v.zona_nombre, 'cp', p.cp, 'intento', v.intento,
          'escaneada', v.escaneada_at is not null, 'resultado', v.resultado, 'motivo', v.motivo,
          'datos', case when v.resultado is null then jsonb_build_object(
              'comprador', d.comprador, 'direccion', d.direccion, 'localidad', d.localidad, 'indicaciones', d.indicaciones,
              'lat', d.lat, 'lng', d.lng, 'telefono', case when s.estado = 'en_reparto' then d.telefono end) end)
        order by v.orden, v.id)
        from logistica_visitas v join logistica_paquetes p on p.id = v.paquete_id
        left join logistica_paquete_datos d on d.paquete_id = p.id
       where v.salida_id = s.id), '[]'));
end $$;

-- ── Retiro en el depósito ───────────────────────────────────────────────────
create or replace function public.logistica_retiro_escanear(p_salida bigint, p_codigo text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s logistica_salidas := logistica_mi_salida(p_salida); v logistica_visitas; p logistica_paquetes; texto text := left(trim(coalesce(p_codigo, '')), 80);
begin
  if s.estado <> 'armando' or s.fecha > logistica_hoy() then raise exception 'Ese recorrido no está para retirar'; end if;
  if texto = '' then raise exception 'No se leyó ningún código'; end if;
  select vi.* into v from logistica_visitas vi join logistica_paquetes pa on pa.id = vi.paquete_id
   where vi.salida_id = s.id and logistica_es_codigo(pa, texto) order by (pa.codigo = texto) desc, vi.id limit 1;
  if v.id is not null then
    update logistica_visitas set escaneada_at = coalesce(escaneada_at, now()) where id = v.id;
    return jsonb_build_object('resultado', case when v.escaneada_at is null then 'ok' else 'repetido' end,
      'visita', v.id, 'venta', (select orden from logistica_paquetes where id = v.paquete_id));
  end if;
  select pa.* into p from logistica_paquetes pa where logistica_es_codigo(pa, texto) order by (pa.codigo = texto) desc, pa.id desc limit 1;
  -- Se guarda el número de venta si se reconoció; si no, el texto leído recortado. Una vez por salida.
  insert into logistica_escaneos_ajenos (salida_id, codigo, paquete_id)
  select s.id, coalesce(p.orden, left(texto, 40)), p.id
   where not exists (select 1 from logistica_escaneos_ajenos where salida_id = s.id and codigo = coalesce(p.orden, left(texto, 40)));
  return jsonb_build_object('resultado', 'ajeno', 'venta', p.orden,
    'situacion', case when p.id is null then 'desconocido'
                      when exists (select 1 from logistica_visitas where paquete_id = p.id and resultado is null) then 'otro_chofer'
                      else 'sin_asignar' end);
end $$;

-- Guarda el orden del recorrido que eligió el chofer.
create or replace function public.logistica_reordenar(p_salida bigint, p_visitas bigint[]) returns void
language plpgsql security definer set search_path = public as $$
declare s logistica_salidas := logistica_mi_salida(p_salida);
begin
  if s.estado = 'cerrada' then raise exception 'Ese recorrido ya está cerrado'; end if;
  update logistica_visitas v set orden = o.n from unnest(p_visitas) with ordinality as o(id, n) where v.id = o.id and v.salida_id = s.id;
end $$;

-- Sale a repartir con lo que escaneó. Lo que faltó queda anotado y vuelve a estar para asignar.
create or replace function public.logistica_salir(p_salida bigint, p_visitas bigint[]) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s logistica_salidas; tarifa numeric; n integer; faltan jsonb;
begin
  perform pg_advisory_xact_lock(hashtext('logistica_asignar'));
  s := logistica_mi_salida(p_salida);
  if s.estado <> 'armando' or s.fecha > logistica_hoy() then raise exception 'Ese recorrido no está para salir'; end if;
  if not exists (select 1 from logistica_visitas where salida_id = s.id and escaneada_at is not null) then
    raise exception 'Escaneá al menos un paquete antes de salir';
  end if;
  tarifa := (logistica_param('tarifa_base') #>> '{}')::numeric;
  if tarifa is null then raise exception 'Todavía no está cargada la tarifa por paquete. Avisá en el depósito.'; end if;

  with fuera as (
    delete from logistica_visitas where salida_id = s.id and escaneada_at is null returning paquete_id),
  vuelven as (
    update logistica_paquetes p set estado = case when p.intentos > 0 then 'fallido' else 'listo' end
      from fuera where p.id = fuera.paquete_id returning p.orden)
  select coalesce(jsonb_agg(orden order by orden), '[]'), count(*) into faltan, n from vuelven;

  update logistica_paquetes p set estado = 'en_reparto' from logistica_visitas v where v.salida_id = s.id and p.id = v.paquete_id;
  update logistica_salidas set estado = 'en_reparto', retirada_at = now(), tarifa_base = tarifa, faltantes = faltan,
    extra_regla = coalesce(logistica_param('extra_multizona') #>> '{}', 'mayor'), extra_aplicado = logistica_extra_salida(s.id)
   where id = s.id;
  perform logistica_reordenar(s.id, p_visitas);
  return jsonb_build_object('faltantes', n);
end $$;

-- ── En la puerta ────────────────────────────────────────────────────────────
create or replace function public.logistica_mi_visita(p_visita bigint) returns public.logistica_visitas
language plpgsql security definer set search_path = public as $$
declare v logistica_visitas; s logistica_salidas;
begin
  select * into v from logistica_visitas where id = p_visita;
  if v.id is null then raise exception 'Esa parada ya no está. Actualizá la pantalla.'; end if;
  s := logistica_mi_salida(v.salida_id);
  select * into v from logistica_visitas where id = p_visita for update;
  if v.resultado is not null then raise exception 'Esa parada ya estaba cargada'; end if;
  if s.estado <> 'en_reparto' then raise exception 'El recorrido no está en reparto'; end if;
  return v;
end $$;

create or replace function public.logistica_cerrar_si_completa(p_salida bigint) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update logistica_salidas s set estado = 'cerrada', cerrada_at = now()
   where s.id = p_salida and s.estado = 'en_reparto'
     and not exists (select 1 from logistica_visitas v where v.salida_id = s.id and v.resultado is null);
  return found;
end $$;

create or replace function public.logistica_entregar(p_visita bigint, p_codigo text, p_dni text, p_otro boolean, p_nombre text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v logistica_visitas := logistica_mi_visita(p_visita); p logistica_paquetes; s logistica_salidas;
  dni text := regexp_replace(coalesce(p_dni, ''), '[.\s-]', '', 'g'); nombre text := nullif(left(trim(coalesce(p_nombre, '')), 80), ''); pago numeric;
begin
  select * into p from logistica_paquetes where id = v.paquete_id for update;
  if not coalesce(logistica_es_codigo(p, p_codigo), false) then raise exception 'Esa etiqueta no es de esta parada'; end if;
  if dni !~ '^\d{7,9}$' then raise exception 'El DNI tiene que tener entre 7 y 9 números'; end if;
  if coalesce(p_otro, false) and coalesce(length(nombre), 0) < 3 then raise exception 'Escribí el nombre de quien recibe'; end if;
  select * into s from logistica_salidas where id = v.salida_id;
  pago := round(coalesce(s.tarifa_base, 0) * case when v.intento > 1
            then coalesce((logistica_param('reintento_pct') #>> '{}')::numeric, 100) / 100 else 1 end, 2);
  insert into logistica_visita_datos (visita_id, recibe_otro, receptor_nombre, receptor_dni)
    values (v.id, coalesce(p_otro, false), case when p_otro then nombre end, dni);
  update logistica_visitas set resultado = 'entregado', resuelta_at = now(), monto = pago where id = v.id;
  update logistica_paquetes set estado = 'entregado', cerrado_at = now() where id = p.id;
  return jsonb_build_object('completa', logistica_cerrar_si_completa(v.salida_id));
end $$;

create or replace function public.logistica_fallar(p_visita bigint, p_motivo text, p_nota text, p_foto text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v logistica_visitas := logistica_mi_visita(p_visita); nota text := nullif(left(trim(coalesce(p_nota, '')), 200), '');
  foto text := nullif(p_foto, ''); maximo integer; devuelto boolean;
begin
  if p_motivo is null or p_motivo not in ('no_habia_nadie','direccion_incorrecta','rechazado','sin_dni','otro') then raise exception 'Elegí un motivo'; end if;
  if p_motivo in ('no_habia_nadie','direccion_incorrecta') then
    if foto is null then raise exception 'Sacá la foto del paquete frente al domicilio'; end if;
    if foto not like logistica_yo() || '/' || v.id || '-%'
       or not exists (select 1 from storage.objects where bucket_id = 'logistica-fotos' and name = foto) then
      raise exception 'La foto no terminó de subir. Probá de nuevo.';
    end if;
  else foto := null; end if;
  if p_motivo = 'otro' and nota is null then raise exception 'Contá brevemente qué pasó'; end if;
  if p_motivo <> 'otro' then nota := null; end if;
  if foto is not null or nota is not null then
    insert into logistica_visita_datos (visita_id, nota, foto_path) values (v.id, nota, foto);
  end if;
  update logistica_visitas set resultado = 'fallido', motivo = p_motivo, resuelta_at = now(), monto = 0 where id = v.id;
  maximo := coalesce((logistica_param('reintentos_max') #>> '{}')::integer, 2);
  update logistica_paquetes set intentos = intentos + 1,
      estado = case when intentos + 1 > maximo then 'devuelto' else 'fallido' end,
      cerrado_at = case when intentos + 1 > maximo then now() end
   where id = v.paquete_id returning estado = 'devuelto' into devuelto;
  return jsonb_build_object('devuelto', devuelto, 'completa', logistica_cerrar_si_completa(v.salida_id));
end $$;

-- ── Panel: cerrar un recorrido que quedó abierto ────────────────────────────
-- Lo que el chofer no cargó vuelve a estar para asignar, sin contar como intento.
create or replace function public.logistica_cerrar_salida(p_salida bigint) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  perform logistica_exigir_admin();
  perform 1 from logistica_salidas where id = p_salida and estado = 'en_reparto' for update;
  if not found then raise exception 'Ese recorrido no está en reparto'; end if;
  with fuera as (
    delete from logistica_visitas where salida_id = p_salida and resultado is null returning paquete_id)
  update logistica_paquetes p set estado = case when p.intentos > 0 then 'fallido' else 'listo' end
    from fuera where p.id = fuera.paquete_id;
  get diagnostics n = row_count;
  perform logistica_cerrar_si_completa(p_salida);
  return n;
end $$;

revoke all on function public.logistica_hoy(), public.logistica_param(text), public.logistica_yo(), public.logistica_mi_salida(bigint),
  public.logistica_es_codigo(public.logistica_paquetes, text), public.logistica_mi_visita(bigint), public.logistica_cerrar_si_completa(bigint),
  public.logistica_mi_recorrido(), public.logistica_retiro_escanear(bigint, text), public.logistica_reordenar(bigint, bigint[]),
  public.logistica_salir(bigint, bigint[]), public.logistica_entregar(bigint, text, text, boolean, text),
  public.logistica_fallar(bigint, text, text, text), public.logistica_cerrar_salida(bigint)
  from public, anon, authenticated;
grant execute on function public.logistica_mi_recorrido(), public.logistica_retiro_escanear(bigint, text), public.logistica_reordenar(bigint, bigint[]),
  public.logistica_salir(bigint, bigint[]), public.logistica_entregar(bigint, text, text, boolean, text),
  public.logistica_fallar(bigint, text, text, text), public.logistica_cerrar_salida(bigint)
  to authenticated;

-- ── Fotos ───────────────────────────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('logistica-fotos', 'logistica-fotos', false, 3145728, array['image/jpeg'])
on conflict (id) do nothing;

-- El chofer solo puede subir una foto de una parada suya que todavía está abierta. No la puede ver, cambiar ni borrar.
create or replace function public.logistica_puede_subir(p_nombre text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from logistica_visitas v join logistica_salidas s on s.id = v.salida_id
    where s.chofer_id = logistica_mi_id() and s.estado = 'en_reparto' and v.resultado is null
      and p_nombre ~ ('^' || s.chofer_id || '/' || v.id || '-[a-z0-9]{6,32}\.jpg$'))
$$;
revoke all on function public.logistica_puede_subir(text) from public, anon;
grant execute on function public.logistica_puede_subir(text) to authenticated;

drop policy if exists logistica_foto_subir on storage.objects;
create policy logistica_foto_subir on storage.objects for insert to authenticated
  with check (bucket_id = 'logistica-fotos' and public.logistica_puede_subir(name));
drop policy if exists logistica_foto_ver on storage.objects;
create policy logistica_foto_ver on storage.objects for select to authenticated
  using (bucket_id = 'logistica-fotos' and public.logistica_es_admin());

-- Fotos para borrar: las de visitas de hace más de N días (salvo reclamo abierto) y las subidas que nunca se usaron.
create or replace function public.logistica_fotos_vencidas() returns setof text
language sql stable security definer set search_path = public as $$
  with r as (select make_interval(days => greatest(1, coalesce((logistica_param('retencion_dias') #>> '{}')::integer, 30))) as plazo)
  select d.foto_path from logistica_visita_datos d
    join logistica_visitas v on v.id = d.visita_id join logistica_paquetes p on p.id = v.paquete_id, r
   where d.foto_path is not null and not p.reclamo_abierto and v.resuelta_at < now() - r.plazo
  union
  select o.name from storage.objects o, r
   where o.bucket_id = 'logistica-fotos' and o.created_at < now() - r.plazo
     and not exists (select 1 from logistica_visita_datos d where d.foto_path = o.name)
  limit 500
$$;
-- Se llama después de sacar los archivos: borra el registro y anota solo cuántos fueron.
create or replace function public.logistica_fotos_borradas(p_rutas text[], p_error text default null) returns void
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  delete from logistica_visita_datos where foto_path = any(p_rutas);
  get diagnostics n = row_count;
  insert into logistica_limpiezas (retencion_dias, registros, fotos, error)
    values (coalesce((logistica_param('retencion_dias') #>> '{}')::integer, 30), n, coalesce(array_length(p_rutas, 1), 0), left(p_error, 200));
end $$;
revoke all on function public.logistica_fotos_vencidas(), public.logistica_fotos_borradas(text[], text) from public, anon, authenticated;
grant execute on function public.logistica_fotos_vencidas(), public.logistica_fotos_borradas(text[], text) to service_role;

create or replace function public.disparar_logistica_fotos() returns bigint
language plpgsql security definer set search_path = public as $$
declare tok text;
begin
  select decrypted_secret into tok from vault.decrypted_secrets where name = 'rev_sync_token' limit 1;
  if tok is null then raise exception 'Falta el secreto rev_sync_token en Vault'; end if;
  return net.http_post(
    url := 'https://fvkbclkofsggbvwcxipa.supabase.co/functions/v1/logistica-limpiar-fotos?t=' || tok,
    body := '{}'::jsonb, timeout_milliseconds := 60000);
end $$;
revoke all on function public.disparar_logistica_fotos() from public, anon, authenticated;
select cron.unschedule(jobid) from cron.job where jobname = 'logistica-fotos';
-- 03:50 de Argentina, después de la limpieza de datos.
select cron.schedule('logistica-fotos', '50 6 * * *', $$select public.disparar_logistica_fotos()$$);

-- ── Dónde repartimos ────────────────────────────────────────────────────────
-- Se arranca solo con CABA. Gran Buenos Aires se suma desde el panel; mientras tanto no se asigna ni se guardan
-- datos de sus compradores.
insert into public.logistica_config (clave, valor, nota) values ('ambitos_reparto', '["caba"]', 'Dónde repartimos: caba, gba')
on conflict (clave) do nothing;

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
    select id from logistica_paquetes where id = any(p_paquetes) and estado in ('listo','asignado','fallido') and (ambito = 'desconocido' or coalesce(logistica_param('ambitos_reparto'), '["caba"]') ? ambito) for update) q;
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

-- ── Código postal → barrio (CABA) ───────────────────────────────────────────
-- Se usa solo cuando el paquete no tiene ubicación en el mapa y la compra no trae un barrio oficial.
create table if not exists public.logistica_cp_barrios (
  cp text primary key check (cp ~ '^1[0-4][0-9]{2}$'),
  barrio text not null check (length(barrio) between 3 and 40),
  seguridad integer not null default 0 check (seguridad between 0 and 100), -- % de las ventas de ese CP en el barrio principal
  otros jsonb not null default '[]',
  fuente text not null default 'manual' check (fuente in ('ventas','manual'))
);
alter table public.logistica_cp_barrios enable row level security;
revoke all on public.logistica_cp_barrios from anon, authenticated;
grant select, insert, update, delete on public.logistica_cp_barrios to authenticated;
drop policy if exists logistica_admin_escribe on public.logistica_cp_barrios;
create policy logistica_admin_escribe on public.logistica_cp_barrios for all to authenticated using (public.logistica_es_admin()) with check (public.logistica_es_admin());

-- Carga inicial: barrio que escribieron los compradores en las ventas propias de Tienda Nube (porcentajes, sin datos de nadie).
insert into public.logistica_cp_barrios (cp, barrio, seguridad, otros, fuente) values
  ('1001', 'Retiro', 75, '[{"barrio": "San Nicolás", "pct": 25}]', 'ventas'),
  ('1008', 'San Nicolás', 50, '[{"barrio": "Retiro", "pct": 25}, {"barrio": "San Telmo", "pct": 25}]', 'ventas'),
  ('1018', 'Recoleta', 100, '[]', 'ventas'),
  ('1023', 'Recoleta', 100, '[]', 'ventas'),
  ('1024', 'Recoleta', 67, '[{"barrio": "Caballito", "pct": 33}]', 'ventas'),
  ('1027', 'Balvanera', 100, '[]', 'ventas'),
  ('1037', 'San Nicolás', 75, '[{"barrio": "Monserrat", "pct": 25}]', 'ventas'),
  ('1048', 'San Nicolás', 100, '[]', 'ventas'),
  ('1053', 'San Nicolás', 100, '[]', 'ventas'),
  ('1058', 'Retiro', 100, '[]', 'ventas'),
  ('1060', 'Recoleta', 100, '[]', 'ventas'),
  ('1063', 'San Telmo', 75, '[{"barrio": "Barracas", "pct": 25}]', 'ventas'),
  ('1066', 'San Telmo', 75, '[{"barrio": "San Nicolás", "pct": 25}]', 'ventas'),
  ('1067', 'Monserrat', 100, '[]', 'ventas'),
  ('1090', 'Balvanera', 100, '[]', 'ventas'),
  ('1091', 'Monserrat', 100, '[]', 'ventas'),
  ('1092', 'Monserrat', 75, '[{"barrio": "San Telmo", "pct": 25}]', 'ventas'),
  ('1095', 'Monserrat', 100, '[]', 'ventas'),
  ('1096', 'Balvanera', 100, '[]', 'ventas'),
  ('1098', 'Monserrat', 80, '[{"barrio": "San Telmo", "pct": 20}]', 'ventas'),
  ('1099', 'San Telmo', 75, '[{"barrio": "Monserrat", "pct": 25}]', 'ventas'),
  ('1107', 'Puerto Madero', 64, '[{"barrio": "Almagro", "pct": 18}, {"barrio": "San Telmo", "pct": 18}]', 'ventas'),
  ('1113', 'Recoleta', 100, '[]', 'ventas'),
  ('1115', 'Recoleta', 75, '[{"barrio": "Palermo", "pct": 25}]', 'ventas'),
  ('1116', 'Recoleta', 100, '[]', 'ventas'),
  ('1117', 'Recoleta', 100, '[]', 'ventas'),
  ('1123', 'Recoleta', 100, '[]', 'ventas'),
  ('1127', 'Recoleta', 100, '[]', 'ventas'),
  ('1128', 'Recoleta', 100, '[]', 'ventas'),
  ('1141', 'San Telmo', 100, '[]', 'ventas'),
  ('1143', 'San Telmo', 75, '[{"barrio": "Barracas", "pct": 25}]', 'ventas'),
  ('1155', 'La Boca', 100, '[]', 'ventas'),
  ('1157', 'La Boca', 100, '[]', 'ventas'),
  ('1161', 'La Boca', 100, '[]', 'ventas'),
  ('1177', 'Almagro', 100, '[]', 'ventas'),
  ('1183', 'Almagro', 60, '[{"barrio": "Palermo", "pct": 40}]', 'ventas'),
  ('1184', 'Caballito', 33, '[{"barrio": "Flores", "pct": 33}, {"barrio": "Palermo", "pct": 33}]', 'ventas'),
  ('1185', 'Almagro', 50, '[{"barrio": "Villa Crespo", "pct": 50}]', 'ventas'),
  ('1188', 'Palermo', 75, '[{"barrio": "Almagro", "pct": 25}]', 'ventas'),
  ('1192', 'Almagro', 100, '[]', 'ventas'),
  ('1195', 'Almagro', 100, '[]', 'ventas'),
  ('1197', 'Almagro', 100, '[]', 'ventas'),
  ('1199', 'Almagro', 100, '[]', 'ventas'),
  ('1206', 'Almagro', 100, '[]', 'ventas'),
  ('1208', 'Almagro', 100, '[]', 'ventas'),
  ('1212', 'Almagro', 75, '[{"barrio": "Balvanera", "pct": 25}]', 'ventas'),
  ('1214', 'Balvanera', 67, '[{"barrio": "Boedo", "pct": 33}]', 'ventas'),
  ('1225', 'San Cristóbal', 75, '[{"barrio": "Balvanera", "pct": 25}]', 'ventas'),
  ('1228', 'Boedo', 100, '[]', 'ventas'),
  ('1229', 'San Cristóbal', 100, '[]', 'ventas'),
  ('1233', 'Boedo', 83, '[{"barrio": "San Cristóbal", "pct": 17}]', 'ventas'),
  ('1234', 'Boedo', 100, '[]', 'ventas'),
  ('1235', 'Caballito', 100, '[]', 'ventas'),
  ('1237', 'Boedo', 67, '[{"barrio": "Parque Patricios", "pct": 33}]', 'ventas'),
  ('1252', 'San Cristóbal', 67, '[{"barrio": "Boedo", "pct": 33}]', 'ventas'),
  ('1259', 'Parque Patricios', 67, '[{"barrio": "Boedo", "pct": 33}]', 'ventas'),
  ('1261', 'Parque Patricios', 100, '[]', 'ventas'),
  ('1264', 'Parque Patricios', 100, '[]', 'ventas'),
  ('1268', 'Barracas', 100, '[]', 'ventas'),
  ('1270', 'Barracas', 100, '[]', 'ventas'),
  ('1272', 'Barracas', 100, '[]', 'ventas'),
  ('1405', 'Caballito', 95, '[]', 'ventas'),
  ('1406', 'Flores', 56, '[{"barrio": "Caballito", "pct": 26}, {"barrio": "Parque Chacabuco", "pct": 11}]', 'ventas'),
  ('1407', 'Floresta', 32, '[{"barrio": "Villa Luro", "pct": 22}, {"barrio": "Parque Avellaneda", "pct": 15}]', 'ventas'),
  ('1408', 'Liniers', 63, '[{"barrio": "Villa Luro", "pct": 13}, {"barrio": "Villa Real", "pct": 10}]', 'ventas'),
  ('1414', 'Villa Crespo', 63, '[{"barrio": "Palermo", "pct": 29}]', 'ventas'),
  ('1416', 'La Paternal', 34, '[{"barrio": "Caballito", "pct": 16}, {"barrio": "Villa Santa Rita", "pct": 14}, {"barrio": "Villa General Mitre", "pct": 12}]', 'ventas'),
  ('1417', 'Villa del Parque', 58, '[{"barrio": "Villa Devoto", "pct": 25}, {"barrio": "Monte Castro", "pct": 13}]', 'ventas'),
  ('1419', 'Villa Pueyrredón', 42, '[{"barrio": "Villa Devoto", "pct": 40}]', 'ventas'),
  ('1424', 'Caballito', 79, '[{"barrio": "Parque Chacabuco", "pct": 19}]', 'ventas'),
  ('1425', 'Palermo', 72, '[{"barrio": "Recoleta", "pct": 26}]', 'ventas'),
  ('1426', 'Belgrano', 36, '[{"barrio": "Colegiales", "pct": 33}, {"barrio": "Palermo", "pct": 27}]', 'ventas'),
  ('1427', 'Chacarita', 47, '[{"barrio": "Villa Ortúzar", "pct": 19}, {"barrio": "Parque Chas", "pct": 12}]', 'ventas'),
  ('1428', 'Belgrano', 88, '[]', 'ventas'),
  ('1429', 'Núñez', 61, '[{"barrio": "Saavedra", "pct": 24}]', 'ventas'),
  ('1430', 'Saavedra', 36, '[{"barrio": "Coghlan", "pct": 27}, {"barrio": "Villa Urquiza", "pct": 18}]', 'ventas'),
  ('1431', 'Villa Urquiza', 88, '[]', 'ventas'),
  ('1437', 'Parque Patricios', 75, '[]', 'ventas'),
  ('1439', 'Villa Lugano', 91, '[]', 'ventas'),
  ('1440', 'Mataderos', 90, '[]', 'ventas')
on conflict (cp) do nothing;
