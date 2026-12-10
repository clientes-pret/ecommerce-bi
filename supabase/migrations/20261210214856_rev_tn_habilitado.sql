-- Tienda Nube solo para los revendedores habilitados (10/12/2026, pedido del usuario: por ahora solo Florinda).
-- Para sumar otro: update rev_revendedores set tiendanube = true where id = …
alter table public.rev_revendedores add column if not exists tiendanube boolean not null default false;
update public.rev_revendedores set tiendanube = true where id = 4; -- FLORINDAHOME

-- El portal pregunta si muestra "Mi Tienda Nube".
create or replace function public.rev_tn_habilitado() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select r.tiendanube from public.rev_revendedores r where r.id = public.rev_mi_id()), false)
$$;
revoke all on function public.rev_tn_habilitado() from public, anon;
grant execute on function public.rev_tn_habilitado() to authenticated;

-- El link para conectar, solo si está habilitado.
create or replace function public.rev_tn_mi_link() returns text
language plpgsql security definer set search_path = public, extensions as $$
declare yo bigint := public.rev_mi_id(); est text; hab boolean; codigo text;
begin
  if yo is null then raise exception 'Tu usuario no es de un revendedor.'; end if;
  select estado, tiendanube into est, hab from public.rev_revendedores where id = yo;
  if est in ('pendiente', 'inactivo') then raise exception 'Tu cuenta todavía no está habilitada: hablá con Pret a Home.'; end if;
  if not hab then raise exception 'Tienda Nube todavía no está habilitada para tu cuenta: hablá con Pret a Home.'; end if;
  codigo := encode(gen_random_bytes(24), 'hex');
  insert into public.rev_tn_invitaciones (huella, revendedor_id, creada_por, vence_at)
  values (encode(digest(codigo, 'sha256'), 'hex'), yo, 'portal', now() + interval '1 hour');
  return codigo;
end $$;
