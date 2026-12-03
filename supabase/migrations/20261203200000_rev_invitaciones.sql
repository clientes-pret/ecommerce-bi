-- Conectar una cuenta de revendedor requiere una invitación de un solo uso, y toda cuenta nueva espera la aprobación
-- del administrador (auditoría de seguridad del 3/12/2026). Antes el link de conexión era fijo y abierto: cualquiera
-- quedaba 'activo', y un revendedor desactivado volvía a 'activo' con solo reconectar.

alter table public.rev_revendedores drop constraint if exists rev_revendedores_estado_check;
alter table public.rev_revendedores add constraint rev_revendedores_estado_check
  check (estado in ('pendiente', 'activo', 'pausado', 'desconectado', 'inactivo'));
alter table public.rev_revendedores alter column estado set default 'pendiente';

-- Cuándo se aprobó la cuenta. Las que ya estaban conectadas quedan aprobadas.
alter table public.rev_revendedores add column if not exists aprobado_at timestamptz;
update public.rev_revendedores set aprobado_at = coalesce(conectado_at, now()) where aprobado_at is null;

-- Del código de la invitación se guarda solo la huella (SHA-256): leyendo la tabla no se puede armar el link.
create table if not exists public.rev_invitaciones (
  id          bigint generated always as identity primary key,
  huella      text not null unique,
  nota        text,
  creada_por  text,
  creada_at   timestamptz not null default now(),
  vence_at    timestamptz not null,
  usada_at    timestamptz,
  ml_user_id  bigint
);
alter table public.rev_invitaciones enable row level security;
revoke all on public.rev_invitaciones from anon, authenticated;
