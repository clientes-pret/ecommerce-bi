-- Logística de última milla propia (Pret a Home / Casa Laván). Etapa 1: modelo de datos, paquetes y limpieza.
-- Los datos personales viven SOLO en logistica_paquete_datos y logistica_visita_datos, que se borran solos.
-- Lo que queda para siempre (paquetes, salidas, visitas) no tiene nombres, teléfonos, direcciones ni documentos.
-- Escribe la función logistica-sync (clave de servicio). Los choferes no tienen rol del panel: cc_rol() les da null.

-- ── Parámetros ──────────────────────────────────────────────────────────────
create table if not exists public.logistica_config (
  clave text primary key,
  valor jsonb not null,
  nota text not null default ''
);
insert into public.logistica_config (clave, valor, nota) values
  ('tarifa_base',      'null',      'Pesos por paquete entregado. PENDIENTE de definir'),
  ('salida_hora',      '"12:00"',   'Hora de la salida diaria'),
  ('extra_multizona',  '"mayor"',   'Salida con varias zonas con extra: mayor | suma. PENDIENTE de confirmar'),
  ('reintento_pct',    '100',       'Porcentaje de la tarifa base que se paga al entregar en un reintento. PENDIENTE'),
  ('reintentos_max',   '2',         'Reintentos antes de devolver al remitente. PENDIENTE'),
  ('retencion_dias',   '30',        'Días que se guardan datos personales y fotos'),
  ('ventana_horaria',  '{"desde":"12:00","hasta":"20:00"}', 'Rango que se le dice al comprador'),
  ('mensaje_whatsapp', '"Hola {nombre}, soy {chofer}, de {marca}. Hoy vamos a estar entregando tu pedido en tu dirección entre las {desde} y las {hasta}. ¡Estate atento!"', 'Mensaje que manda el chofer'),
  ('meta_diaria',      'null',      'Meta de ganancia diaria en pesos (opcional)'),
  ('meta_mensual',     'null',      'Meta de ganancia mensual en pesos (opcional)'),
  ('logros',           '{"racha":10,"mes_a":50,"mes_b":100}', 'Umbrales de las insignias'),
  ('ml_subestados',    '["printed"]', 'Subestados de envío de Mercado Libre que cuentan como paquete armado'),
  ('gba_cp',           '[[1600,1899]]', 'Rangos de código postal que se consideran Gran Buenos Aires')
on conflict (clave) do nothing;

-- ── Tipos de envío: qué entra al reparto propio ─────────────────────────────
create table if not exists public.logistica_tipos_envio (
  id bigint generated always as identity primary key,
  canal text not null check (canal in ('ml','tn')),
  clave text not null,                       -- ML: logistic_type. TN: nombre de la opción de envío
  nombre text not null,
  incluir boolean not null default false,
  revisado boolean not null default false,   -- false = apareció solo y nadie lo confirmó todavía
  pendientes integer not null default 0,     -- paquetes armados de este tipo en la última sincronización
  visto_at timestamptz not null default now(),
  unique (canal, clave)
);
insert into public.logistica_tipos_envio (canal, clave, nombre, incluir, revisado) values
  ('ml', 'self_service',  'Mercado Libre Flex',    true,  true),
  ('ml', 'cross_docking', 'Mercado Libre Colecta', false, true),
  ('ml', 'xd_drop_off',   'Mercado Libre Punto de despacho', false, true),
  ('ml', 'drop_off',      'Mercado Libre Correo',  false, true)
on conflict (canal, clave) do nothing;

-- ── Zonas ───────────────────────────────────────────────────────────────────
create table if not exists public.logistica_zonas (
  id bigint generated always as identity primary key,
  nombre text not null unique,
  extra numeric not null default 0 check (extra >= 0),
  activa boolean not null default true
);
create table if not exists public.logistica_localidades (
  id bigint generated always as identity primary key,
  zona_id bigint not null references public.logistica_zonas(id) on delete cascade,
  cp text unique,          -- código postal de 4 dígitos
  nombre text unique,      -- barrio o localidad, normalizado (minúsculas, sin acentos)
  check ((cp is null) <> (nombre is null))
);

-- ── Choferes ────────────────────────────────────────────────────────────────
create table if not exists public.logistica_choferes (
  id bigint generated always as identity primary key,
  user_id uuid unique references auth.users(id) on delete set null,
  usuario text not null unique check (usuario ~ '^[a-z0-9._-]{3,30}$'),
  nombre text not null,
  activo boolean not null default true,
  meta_diaria numeric,
  meta_mensual numeric,
  creado_at timestamptz not null default now()
);

-- ── Paquetes (sin datos personales) ─────────────────────────────────────────
create table if not exists public.logistica_paquetes (
  id bigint generated always as identity primary key,
  canal text not null check (canal in ('ml','tn')),
  marca text not null check (marca in ('pret','lavan')),
  externo_id text not null,                  -- ML: id de envío. TN: id de la orden
  orden text not null,                       -- número visible de la venta
  codigo text not null unique,               -- lo que identifica la etiqueta al escanear
  tipo_envio_id bigint not null references public.logistica_tipos_envio(id),
  ambito text not null check (ambito in ('caba','gba','fuera','desconocido')),
  barrio text,
  cp text,
  zona_id bigint references public.logistica_zonas(id) on delete set null,
  estado text not null default 'listo'
    check (estado in ('listo','asignado','en_reparto','entregado','fallido','devuelto','fuera')),
  intentos integer not null default 0,
  reclamo_abierto boolean not null default false,  -- frena el borrado de sus datos
  creado_at timestamptz not null default now(),
  visto_at timestamptz not null default now(),
  cerrado_at timestamptz,                    -- entregado, devuelto o dejó de estar pendiente
  unique (canal, marca, externo_id)
);
create index if not exists logistica_paquetes_estado on public.logistica_paquetes (estado, zona_id);

create table if not exists public.logistica_paquete_datos (
  paquete_id bigint primary key references public.logistica_paquetes(id) on delete cascade,
  comprador text,
  telefono text,
  dni text,
  direccion text,
  localidad text,
  indicaciones text,
  lat double precision,
  lng double precision,
  geo_fuente text check (geo_fuente in ('mercadolibre','georef','manual','sin_ubicar')),
  actualizado_at timestamptz not null default now()
);

-- ── Salidas y visitas ───────────────────────────────────────────────────────
create table if not exists public.logistica_salidas (
  id bigint generated always as identity primary key,
  fecha date not null,
  chofer_id bigint not null references public.logistica_choferes(id),
  estado text not null default 'armando' check (estado in ('armando','en_reparto','cerrada')),
  tarifa_base numeric,                       -- fijada al salir: cambiar la tarifa no altera lo hecho
  extra_aplicado numeric not null default 0,
  extra_regla text,
  creada_at timestamptz not null default now(),
  retirada_at timestamptz,
  cerrada_at timestamptz
);
create index if not exists logistica_salidas_chofer on public.logistica_salidas (chofer_id, fecha);

create table if not exists public.logistica_liquidaciones (
  id bigint generated always as identity primary key,
  chofer_id bigint not null references public.logistica_choferes(id),
  desde date not null,
  hasta date not null check (hasta >= desde),
  entregas integer not null,
  base numeric not null,
  extras numeric not null,
  total numeric not null,
  estado text not null default 'pendiente' check (estado in ('pendiente','pagada')),
  creada_at timestamptz not null default now(),
  pagada_at timestamptz
);

create table if not exists public.logistica_visitas (
  id bigint generated always as identity primary key,
  salida_id bigint not null references public.logistica_salidas(id) on delete cascade,
  paquete_id bigint not null references public.logistica_paquetes(id),
  orden integer not null default 0,          -- posición en el recorrido
  intento integer not null default 1,
  escaneada_at timestamptz,                  -- retiro en el depósito
  resultado text check (resultado in ('entregado','fallido')),
  motivo text check (motivo in ('no_habia_nadie','direccion_incorrecta','rechazado','sin_dni','otro')),
  resuelta_at timestamptz,
  zona_id bigint references public.logistica_zonas(id) on delete set null,
  zona_nombre text,
  monto numeric not null default 0,          -- fijado al resolver la visita
  liquidacion_id bigint references public.logistica_liquidaciones(id) on delete set null,
  unique (salida_id, paquete_id)
);
-- Un paquete no puede estar en dos recorridos abiertos a la vez.
create unique index if not exists logistica_visitas_abierta on public.logistica_visitas (paquete_id) where resultado is null;

create table if not exists public.logistica_visita_datos (
  visita_id bigint primary key references public.logistica_visitas(id) on delete cascade,
  recibe_otro boolean not null default false,
  receptor_nombre text,
  receptor_dni text,
  nota text,
  foto_path text,
  creado_at timestamptz not null default now()
);

create table if not exists public.logistica_escaneos_ajenos (
  id bigint generated always as identity primary key,
  salida_id bigint not null references public.logistica_salidas(id) on delete cascade,
  codigo text not null,
  paquete_id bigint references public.logistica_paquetes(id) on delete set null,
  escaneado_at timestamptz not null default now()
);

create table if not exists public.logistica_logros (
  chofer_id bigint not null references public.logistica_choferes(id) on delete cascade,
  logro text not null,
  fecha date not null,
  primary key (chofer_id, logro)
);

-- ── Registros de corridas (solo cantidades) ─────────────────────────────────
create table if not exists public.logistica_sync_corridas (
  id bigint generated always as identity primary key,
  inicio timestamptz not null default now(),
  fin timestamptz,
  ok boolean,
  resumen jsonb not null default '{}'
);
create table if not exists public.logistica_limpiezas (
  id bigint generated always as identity primary key,
  corrida_at timestamptz not null default now(),
  retencion_dias integer not null,
  registros integer not null,
  fotos integer not null default 0,
  error text
);

-- ── Permisos ────────────────────────────────────────────────────────────────
create or replace function public.logistica_es_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.cc_rol() in ('admin','dueno'), false)
$$;
create or replace function public.logistica_mi_id() returns bigint
language sql stable security definer set search_path = public as $$
  select id from public.logistica_choferes where user_id = auth.uid() and activo
$$;
revoke all on function public.logistica_es_admin(), public.logistica_mi_id() from public, anon;
grant execute on function public.logistica_es_admin(), public.logistica_mi_id() to authenticated;

do $$
declare t text;
begin
  foreach t in array array['logistica_config','logistica_tipos_envio','logistica_zonas','logistica_localidades',
    'logistica_choferes','logistica_paquetes','logistica_paquete_datos','logistica_salidas','logistica_liquidaciones',
    'logistica_visitas','logistica_visita_datos','logistica_escaneos_ajenos','logistica_logros',
    'logistica_sync_corridas','logistica_limpiezas']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('drop policy if exists logistica_admin_lee on public.%I', t);
    execute format('create policy logistica_admin_lee on public.%I for select to authenticated using (public.logistica_es_admin())', t);
  end loop;
  -- El panel (admin/dueño) edita los parámetros, las zonas y la marca de reclamo. El resto se escribe por funciones.
  foreach t in array array['logistica_config','logistica_tipos_envio','logistica_zonas','logistica_localidades']
  loop
    execute format('grant insert, update, delete on public.%I to authenticated', t);
    execute format('drop policy if exists logistica_admin_escribe on public.%I', t);
    execute format('create policy logistica_admin_escribe on public.%I for all to authenticated using (public.logistica_es_admin()) with check (public.logistica_es_admin())', t);
  end loop;
end $$;

grant update (reclamo_abierto, zona_id) on public.logistica_paquetes to authenticated;
drop policy if exists logistica_admin_marca on public.logistica_paquetes;
create policy logistica_admin_marca on public.logistica_paquetes for update to authenticated
  using (public.logistica_es_admin()) with check (public.logistica_es_admin());

-- El chofer solo lee lo suyo. No lee logistica_paquete_datos directo (incluye el DNI del comprador):
-- la app lo recibirá por una función que devuelve únicamente lo que necesita de sus paradas abiertas.
drop policy if exists logistica_chofer_lee on public.logistica_choferes;
create policy logistica_chofer_lee on public.logistica_choferes for select to authenticated using (id = public.logistica_mi_id());
drop policy if exists logistica_chofer_lee on public.logistica_salidas;
create policy logistica_chofer_lee on public.logistica_salidas for select to authenticated using (chofer_id = public.logistica_mi_id());
drop policy if exists logistica_chofer_lee on public.logistica_visitas;
create policy logistica_chofer_lee on public.logistica_visitas for select to authenticated
  using (exists (select 1 from public.logistica_salidas s where s.id = salida_id and s.chofer_id = public.logistica_mi_id()));
drop policy if exists logistica_chofer_lee on public.logistica_paquetes;
create policy logistica_chofer_lee on public.logistica_paquetes for select to authenticated
  using (exists (select 1 from public.logistica_visitas v join public.logistica_salidas s on s.id = v.salida_id
                 where v.paquete_id = logistica_paquetes.id and s.chofer_id = public.logistica_mi_id()));
drop policy if exists logistica_chofer_lee on public.logistica_liquidaciones;
create policy logistica_chofer_lee on public.logistica_liquidaciones for select to authenticated using (chofer_id = public.logistica_mi_id());
drop policy if exists logistica_chofer_lee on public.logistica_logros;
create policy logistica_chofer_lee on public.logistica_logros for select to authenticated using (chofer_id = public.logistica_mi_id());

-- ── Limpieza diaria de datos personales ─────────────────────────────────────
-- No toca: paquetes todavía abiertos (listo/asignado/en reparto/fallido a reintentar) ni los marcados con reclamo.
-- Las visitas con foto NO se borran acá: el archivo hay que sacarlo por la API de Storage (etapa 4).
create or replace function public.logistica_limpiar() returns integer
language plpgsql security definer set search_path = public as $$
declare dias integer; a integer; b integer; c integer;
begin
  select greatest(1, (valor #>> '{}')::integer) into dias from logistica_config where clave = 'retencion_dias';
  dias := coalesce(dias, 30);

  delete from logistica_paquete_datos d using logistica_paquetes p
   where p.id = d.paquete_id and not p.reclamo_abierto
     and p.estado in ('entregado','devuelto','fuera')
     and p.cerrado_at < now() - make_interval(days => dias);
  get diagnostics a = row_count;

  delete from logistica_visita_datos d using logistica_visitas v, logistica_paquetes p
   where v.id = d.visita_id and p.id = v.paquete_id and not p.reclamo_abierto
     and d.foto_path is null
     and v.resuelta_at < now() - make_interval(days => dias);
  get diagnostics b = row_count;

  delete from logistica_escaneos_ajenos where escaneado_at < now() - make_interval(days => dias);
  get diagnostics c = row_count;

  delete from logistica_sync_corridas where inicio < now() - interval '90 days';

  insert into logistica_limpiezas (retencion_dias, registros) values (dias, a + b + c);
  return a + b + c;
end $$;
revoke all on function public.logistica_limpiar() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'logistica-limpieza';
-- 03:40 de Argentina.
select cron.schedule('logistica-limpieza', '40 6 * * *', $$select public.logistica_limpiar()$$);
