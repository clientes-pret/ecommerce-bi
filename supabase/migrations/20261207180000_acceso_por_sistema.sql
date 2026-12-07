-- Acceso por sistema (7/12/2026): cada persona del equipo tiene la lista de sistemas que puede usar
-- (cc_perfiles.sistemas, se tilda en Usuarios y accesos). Dueño y admin entran a todo. El rol de los demás queda
-- solo como etiqueta: ya no da ningún acceso. Claves: reposicion, gestion, logistica, marketing, operaciones,
-- mercadolibre, recepcion, kits, revendedores.

alter table public.cc_perfiles add column if not exists sistemas text[] not null default '{}';
alter table public.cc_perfiles drop constraint cc_perfiles_rol_check;
alter table public.cc_perfiles add constraint cc_perfiles_rol_check
  check (rol = any (array['deposito','admin','dueno','marketing','mercadolibre','equipo']));

-- Cada uno conserva lo que ya tenía.
update public.cc_perfiles p set sistemas = array_remove(array[
    case p.rol when 'deposito' then 'recepcion' when 'marketing' then 'marketing' when 'mercadolibre' then 'mercadolibre' end,
    case when coalesce(u.raw_app_meta_data -> 'permisos', '[]'::jsonb) ? 'panel_revendedores' then 'revendedores' end], null)
  from auth.users u where u.id = p.id and p.rol not in ('admin','dueno');

create or replace function public.tiene_sistema(variadic p_sistemas text[]) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select rol in ('admin','dueno') or sistemas && p_sistemas from public.cc_perfiles where id = auth.uid()), false)
$$;
revoke all on function public.tiene_sistema(text[]) from public, anon;
grant execute on function public.tiene_sistema(text[]) to authenticated;

-- cc_rol() sigue respondiendo lo que esperan las reglas existentes: admin/dueño, o 'deposito' si tiene Recepción.
create or replace function public.cc_rol() returns text
language sql stable security definer set search_path = public as $$
  select case when rol in ('admin','dueno') then rol when 'recepcion' = any (sistemas) then 'deposito' end
  from public.cc_perfiles where id = auth.uid()
$$;
create or replace function public.mkt_rol() returns text
language sql stable security definer set search_path = public as $$
  select case when rol in ('admin','dueno') then rol when 'marketing' = any (sistemas) then 'marketing' end
  from public.cc_perfiles where id = auth.uid()
$$;
create or replace function public.mlc_rol() returns text
language sql stable security definer set search_path = public as $$
  select case when rol in ('admin','dueno') then rol when 'mercadolibre' = any (sistemas) then 'mercadolibre' end
  from public.cc_perfiles where id = auth.uid()
$$;
create or replace function public.rev_es_admin() returns boolean
language sql stable security definer set search_path = public as $$ select public.tiene_sistema('revendedores') $$;
create or replace function public.logistica_es_admin() returns boolean
language sql stable security definer set search_path = public as $$ select public.tiene_sistema('logistica') $$;

-- Reglas de las tablas que hoy dicen «solo admin/dueño»: pasan a pedir el sistema que las usa.
do $$
declare
  viejo constant text := 'cc_rol\(\) = ANY \(ARRAY\[''admin''::text, ''dueno''::text\]\)';
  m record; p record; nuevo text; sql text; hechas int := 0;
begin
  for m in select * from (values
    ('armado_controles','''operaciones'''), ('armado_despachos','''operaciones'''), ('armado_items','''operaciones'''), ('busqueda_profunda','''operaciones'''),
    ('kits_ml','''kits'''),
    ('cc_adelantos_sueldo','''gestion'''), ('cc_costos','''gestion'''), ('cc_costos_recurrentes','''gestion'''), ('cc_cotizaciones_usd','''gestion'''),
    ('cc_equipo','''gestion'''), ('cc_movimientos','''gestion'''), ('cc_productos','''gestion'''), ('cc_proveedores','''gestion'''),
    ('cc_planilla_corridas','''gestion'''), ('cc_recepciones','''gestion'''), ('cc_recepcion_items','''gestion'''), ('oc_ingresos','''gestion'''),
    ('cf_compromisos','''gestion'''), ('cf_liberaciones','''gestion'''), ('cf_liberaciones_pendientes','''gestion'''), ('cf_mp_egresos','''gestion'''),
    ('cf_pagonube_movimientos','''gestion'''), ('cf_saldos','''gestion'''), ('cf_tn_medios','''gestion'''),
    ('scorecard_ads_dia','''gestion'''), ('scorecard_canal_dia','''gestion'''), ('scorecard_dias','''gestion'''), ('scorecard_flex_dia','''gestion'''), ('scorecard_notas','''gestion'''),
    ('prov_acciones','''reposicion'',''gestion'''), ('prov_links','''reposicion'',''gestion'''), ('prov_respuestas','''reposicion'',''gestion'''),
    ('repo_pedidos','''reposicion'',''gestion'''), ('repo_pedido_items','''reposicion'',''gestion''')
  ) as t(tabla, claves) loop
    nuevo := 'public.tiene_sistema(' || m.claves || ')';
    for p in select policyname, qual, with_check from pg_policies
      where schemaname = 'public' and tablename = m.tabla and (coalesce(qual,'') || coalesce(with_check,'')) ~ viejo loop
      sql := format('alter policy %I on public.%I', p.policyname, m.tabla);
      if p.qual is not null then sql := sql || ' using (' || regexp_replace(p.qual, viejo, nuevo, 'g') || ')'; end if;
      if p.with_check is not null then sql := sql || ' with check (' || regexp_replace(p.with_check, viejo, nuevo, 'g') || ')'; end if;
      execute sql; hechas := hechas + 1;
    end loop;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = m.tabla and (coalesce(qual,'') || coalesce(with_check,'')) ~ 'tiene_sistema') then
      raise exception 'No se actualizó ninguna regla de %', m.tabla;
    end if;
  end loop;
end $$;

-- Reglas de «cualquiera con rol»: además, quien usa esos datos desde Gestión o Reposición.
alter policy prod_read on public.cc_productos using (public.cc_rol() is not null or public.tiene_sistema('reposicion','gestion'));
alter policy prov_read on public.cc_proveedores using (public.cc_rol() is not null or public.tiene_sistema('reposicion','gestion'));
alter policy alias_rw on public.cc_alias_sku using (public.cc_rol() is not null or public.tiene_sistema('gestion'))
  with check (public.cc_rol() is not null or public.tiene_sistema('gestion'));
alter policy rec_insert on public.cc_recepciones with check ((public.cc_rol() is not null or public.tiene_sistema('gestion')) and cargado_por = auth.uid());

do $$
declare p record;
begin
  for p in select policyname, cmd from pg_policies where schemaname = 'storage' and tablename = 'objects'
    and (coalesce(qual,'') || coalesce(with_check,'')) ~ '''remitos''' loop
    if p.cmd = 'SELECT' then
      execute format('alter policy %I on storage.objects using (bucket_id = ''remitos'' and (public.tiene_sistema(''gestion'') or owner = auth.uid()))', p.policyname);
    elsif p.cmd = 'INSERT' then
      execute format('alter policy %I on storage.objects with check (bucket_id = ''remitos'' and (public.cc_rol() is not null or public.tiene_sistema(''gestion'')))', p.policyname);
    end if;
  end loop;
end $$;

-- Controles escritos dentro de funciones: se cambia solo esa línea.
do $$
declare m record; f record; def text;
begin
  for m in select * from (values
    ('prov_permiso', 'coalesce(cc_rol(), '''') not in (''admin'', ''dueno'')', 'not public.tiene_sistema(''reposicion'',''gestion'')'),
    ('oc_cerrar_con_faltante', 'coalesce(cc_rol(), '''') not in (''admin'', ''dueno'')', 'not public.tiene_sistema(''gestion'')'),
    ('oc_marcar_recibido', 'coalesce(cc_rol(), '''') not in (''admin'', ''dueno'')', 'not public.tiene_sistema(''gestion'')'),
    ('oc_marcar_todo_recibido', 'coalesce(cc_rol(), '''') not in (''admin'', ''dueno'')', 'not public.tiene_sistema(''gestion'')'),
    ('oc_reabrir', 'coalesce(cc_rol(), '''') not in (''admin'', ''dueno'')', 'not public.tiene_sistema(''gestion'')'),
    ('rec_proveedores', 'if cc_rol() is null then', 'if cc_rol() is null and not public.tiene_sistema(''reposicion'',''gestion'') then'),
    ('rec_anular', 'if cc_rol() is null then', 'if cc_rol() is null and not public.tiene_sistema(''reposicion'',''gestion'') then'),
    ('rec_anular', 'cc_rol() not in (''admin'', ''dueno'') and', 'not public.tiene_sistema(''reposicion'',''gestion'') and'),
    ('rev_devolucion_deshacer', 'not public.rev_es_admin()', 'not (public.rev_es_admin() or public.tiene_sistema(''operaciones''))'),
    ('rev_devolucion_recibir', 'not public.rev_es_admin()', 'not (public.rev_es_admin() or public.tiene_sistema(''operaciones''))'),
    ('rev_devoluciones_listar', 'where public.rev_es_admin()', 'where (public.rev_es_admin() or public.tiene_sistema(''operaciones''))')
  ) as t(fn, antes, despues) loop
    for f in select oid from pg_proc where pronamespace = 'public'::regnamespace and proname = m.fn loop
      def := pg_get_functiondef(f.oid);
      if position(m.antes in def) = 0 then raise exception 'No encontré el control en %', m.fn; end if;
      execute replace(def, m.antes, m.despues);
    end loop;
  end loop;
end $$;
