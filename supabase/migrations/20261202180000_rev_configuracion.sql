-- Configuración de cada revendedor para sus publicaciones nuevas (2/12/2026): hasta dos fotos finales y una descripción de la
-- empresa que se agrega después de la descripción del producto. La lee y escribe solo la función rev-publicar (servicio).
create table if not exists public.rev_configuracion (
  revendedor_id        bigint primary key references public.rev_revendedores(id) on delete cascade,
  descripcion_empresa  text,
  foto1_url            text,
  foto2_url            text,
  actualizado_at       timestamptz not null default now(),
  actualizado_por      text
);
alter table public.rev_configuracion enable row level security;
revoke all on public.rev_configuracion from anon, authenticated;
grant select, insert, update, delete on public.rev_configuracion to service_role;

-- Fotos finales: archivos públicos (Mercado Libre las descarga por link), los sube solo el servicio.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('rev-fotos', 'rev-fotos', true, 5242880, array['image/jpeg', 'image/png'])
on conflict (id) do nothing;
