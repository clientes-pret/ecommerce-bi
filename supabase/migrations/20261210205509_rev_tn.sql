-- Revendedores en Tienda Nube, fase 1 (10/12/2026): conectar la tienda del revendedor, vincular sus variantes por SKU
-- y mandarle el stock. Módulo aislado: no toca ninguna tabla ni función de Mercado Libre (salvo sumar 'rev-tn/sync' a
-- la lista de disparar_rev_funcion). El stock NO se vuelve a leer de Ecomm-App: sale de rev_stock_ofrecido, que ya
-- llena rev-sync cada 5 minutos.

-- Una fila por tienda conectada. El token de Tienda Nube no vence: deja de servir solo si el revendedor desinstala la app.
create table if not exists public.rev_tn_tiendas (
  id              bigint generated always as identity primary key,
  revendedor_id   bigint not null references public.rev_revendedores(id) on delete cascade,
  store_id        bigint not null unique,
  token           text not null,
  scopes          text,
  nombre          text,
  url             text,
  estado          text not null default 'activa' check (estado in ('activa', 'desinstalada')),
  -- Interruptor propio de Tienda Nube (independiente de "Sincroniza stock" de ML). Arranca apagado: se calcula qué se
  -- mandaría (rev_tn_stock_pendiente con en_vivo = false) sin mandar nada.
  sincroniza      boolean not null default false,
  location_id     text,           -- tiendas con varios depósitos: a cuál se manda el stock (null = el primero)
  cursor_ordenes  timestamptz,    -- fase 3: conciliación diaria de ventas
  conectado_at    timestamptz not null default now(),
  actualizado_at  timestamptz not null default now()
);
create index if not exists rev_tn_tiendas_rev on public.rev_tn_tiendas (revendedor_id);

-- Variantes de la tienda del revendedor vinculadas a un SKU del catálogo de revendedores.
create table if not exists public.rev_tn_publicaciones (
  id                      bigint generated always as identity primary key,
  revendedor_id           bigint not null references public.rev_revendedores(id) on delete cascade,
  store_id                bigint not null references public.rev_tn_tiendas(store_id) on delete cascade,
  product_id              bigint not null,
  variant_id              bigint not null,
  sku                     text not null,
  vinculo                 text not null default 'auto' check (vinculo in ('creada', 'auto', 'manual')),
  ultima_cantidad_enviada integer,
  ultimo_envio_at         timestamptz,
  creado_at               timestamptz not null default now(),
  actualizado_at          timestamptz not null default now(),
  unique (store_id, variant_id)
);
create index if not exists rev_tn_publicaciones_producto on public.rev_tn_publicaciones (store_id, product_id);
create index if not exists rev_tn_publicaciones_sku on public.rev_tn_publicaciones (lower(trim(sku)));

-- Invitaciones para conectar una Tienda Nube. Van aparte de rev_invitaciones (las de ML) para que un link de una no
-- sirva en la otra. Cada una es para un revendedor que ya existe; de un solo uso, vence a los 7 días.
create table if not exists public.rev_tn_invitaciones (
  id             bigint generated always as identity primary key,
  huella         text not null unique,
  revendedor_id  bigint not null references public.rev_revendedores(id) on delete cascade,
  creada_por     text,
  creada_at      timestamptz not null default now(),
  vence_at       timestamptz not null,
  usada_at       timestamptz,
  store_id       bigint
);

alter table public.rev_tn_tiendas enable row level security;
alter table public.rev_tn_publicaciones enable row level security;
alter table public.rev_tn_invitaciones enable row level security;
revoke all on public.rev_tn_tiendas, public.rev_tn_publicaciones, public.rev_tn_invitaciones from anon, authenticated;

-- Qué stock hay que mandar a cada variante vinculada. Mismas reglas que rev-sync para ML:
--   - cuentas propias (rev_config.cuentas_propias / solo_publicaciones) nunca;
--   - revendedor activo: lo ofrecido con su colchón (rev_ofrecido_de); en vivo solo si la tienda tiene `sincroniza`;
--   - desactivado con "stock en 0": 0, siempre en vivo;
--   - sin una lectura de Ecomm-App de los últimos 30 minutos no se manda nada (mejor no mandar que mandar viejo).
-- Solo devuelve lo que CAMBIÓ: el cron lo usa para no despertar la función cuando no hay nada que hacer.
create or replace function public.rev_tn_stock_pendiente()
returns table (store_id bigint, product_id bigint, variant_id bigint, sku text, nueva integer, en_vivo boolean)
language sql stable security definer set search_path = public as $$
  with cp as (select coalesce((select valor from public.rev_config where clave = 'cuentas_propias'), '[]'::jsonb) as v),
  t as (
    select t.store_id, t.sincroniza, r.id as rev, r.estado
    from public.rev_tn_tiendas t
    join public.rev_revendedores r on r.id = t.revendedor_id
    cross join cp
    where t.estado = 'activa'
      and not r.solo_publicaciones
      and not (cp.v @> to_jsonb(r.ml_user_id))
      and (r.estado = 'activo' or (r.estado = 'inactivo' and r.desactivado_modo = 'stock_cero'))
  )
  select p.store_id, p.product_id, p.variant_id, p.sku, x.nueva, (t.estado = 'inactivo' or t.sincroniza)
  from public.rev_tn_publicaciones p
  join t on t.store_id = p.store_id
  left join public.rev_catalogo c on lower(trim(c.sku)) = lower(trim(p.sku)) and c.habilitado
  left join public.rev_stock_ofrecido s on lower(trim(s.sku)) = lower(trim(p.sku)) and s.consultado_at > now() - interval '30 minutes'
  cross join lateral (
    select case when t.estado = 'inactivo' then 0
                when c.sku is null or s.sku is null then null
                else public.rev_ofrecido_de(s.stock_ecomm, c.colchon_override, t.rev) end as nueva
  ) x
  where x.nueva is not null and x.nueva is distinct from p.ultima_cantidad_enviada
$$;
revoke all on function public.rev_tn_stock_pendiente() from public, anon, authenticated;

-- Registra de una vez lo que se mandó (una sola sentencia por corrida, no una por variante).
-- p = [{"store_id":1,"variant_id":2,"cantidad":3}, ...]
create or replace function public.rev_tn_marcar_enviado(p jsonb) returns integer
language sql security definer set search_path = public as $$
  with x as (select (e->>'store_id')::bigint s, (e->>'variant_id')::bigint v, (e->>'cantidad')::int c from jsonb_array_elements(p) e),
  u as (
    update public.rev_tn_publicaciones r set ultima_cantidad_enviada = x.c, ultimo_envio_at = now(), actualizado_at = now()
    from x where r.store_id = x.s and r.variant_id = x.v returning 1
  )
  select count(*)::int from u
$$;
revoke all on function public.rev_tn_marcar_enviado(jsonb) from public, anon, authenticated;

-- Cuáles de estos SKU son del catálogo de revendedores (sin distinguir mayúsculas ni espacios). Así la función no
-- tiene que bajar el catálogo entero para vincular un producto.
create or replace function public.rev_tn_skus_catalogo(p text[]) returns setof text
language sql stable security definer set search_path = public as $$
  select distinct lower(trim(c.sku)) from public.rev_catalogo c
  where c.habilitado and lower(trim(c.sku)) = any (select lower(trim(x)) from unnest(p) x)
$$;
revoke all on function public.rev_tn_skus_catalogo(text[]) from public, anon, authenticated;

-- Invitación para conectar la Tienda Nube de un revendedor (la crea el administrador desde el portal). Devuelve el
-- código una sola vez; en la base queda la huella (sha256), igual que las de ML.
create or replace function public.rev_tn_invitar(p_revendedor bigint) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare codigo text;
begin
  if not public.rev_es_admin() then raise exception 'Solo el administrador puede invitar.'; end if;
  if not exists (select 1 from public.rev_revendedores where id = p_revendedor) then raise exception 'No existe ese revendedor.'; end if;
  codigo := encode(gen_random_bytes(24), 'hex');
  insert into public.rev_tn_invitaciones (huella, revendedor_id, creada_por, vence_at)
  values (encode(digest(codigo, 'sha256'), 'hex'), p_revendedor, coalesce(auth.jwt()->>'email', 'administrador'), now() + interval '7 days');
  return codigo;
end $$;
revoke all on function public.rev_tn_invitar(bigint) from public, anon;
grant execute on function public.rev_tn_invitar(bigint) to authenticated;

-- Disparador: misma lista que la vigente + 'rev-tn/sync'.
create or replace function public.disparar_rev_funcion(p_nombre text) returns bigint
language plpgsql security definer set search_path = public, extensions, vault as $$
declare tok text; req bigint;
begin
  if p_nombre not in ('rev-sync', 'rev-vincular', 'rev-ordenes', 'rev-conciliar', 'rev-publicar', 'rev-catalogo', 'rev-recibido', 'rev-tn/sync') then
    raise exception 'Función no permitida: %', p_nombre;
  end if;
  select decrypted_secret into tok from vault.decrypted_secrets where name = 'rev_sync_token' limit 1;
  if tok is null then raise exception 'Falta el secreto rev_sync_token en Vault'; end if;
  select net.http_post(
    url := 'https://fvkbclkofsggbvwcxipa.supabase.co/functions/v1/' || p_nombre || '?t=' || tok,
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  ) into req;
  return req;
end $$;
revoke all on function public.disparar_rev_funcion(text) from public, anon, authenticated;
