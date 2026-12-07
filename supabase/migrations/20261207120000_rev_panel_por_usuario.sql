-- Paneles extra por usuario (7/12/2026): además de dueño y admin, administra Revendedores quien tenga el permiso
-- 'panel_revendedores' (se tilda en Usuarios y accesos). Se lee de auth.users y no del token: al destildarlo se corta
-- en el momento. Exige perfil en cc_perfiles, así "Quitar acceso" también lo apaga.
create or replace function public.rev_es_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.cc_rol() in ('admin', 'dueno'), false)
    or exists (
      select 1 from public.cc_perfiles p join auth.users u on u.id = p.id
      where p.id = auth.uid() and coalesce(u.raw_app_meta_data -> 'permisos', '[]'::jsonb) ? 'panel_revendedores')
$$;
