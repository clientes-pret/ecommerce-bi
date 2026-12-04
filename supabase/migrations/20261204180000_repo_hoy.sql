-- Pantalla "Qué hacer hoy" (pedido del usuario, 4/12/2026): demora de entrega por proveedor, tareas pospuestas y
-- ventas de los últimos 7 días contra las 4 semanas anteriores. No cambia ninguna fórmula de reposición.

-- Cuántos días tarda cada proveedor desde que se le pide. Sin fila = 15. (repo_proveedor_plazo es el plazo de PAGO.)
create table if not exists repo_proveedor_entrega (
  proveedor  text primary key,
  dias       integer not null check (dias between 1 and 180),
  updated_at timestamptz not null default now(),
  updated_by text
);

-- "Recordámelo después": la tarea no vuelve a aparecer hasta la fecha `hasta` (incluida).
create table if not exists repo_hoy_pospuesto (
  clave      text primary key,
  hasta      date not null,
  creado_at  timestamptz not null default now(),
  creado_por text
);

alter table repo_proveedor_entrega enable row level security;
alter table repo_hoy_pospuesto enable row level security;
revoke all on repo_proveedor_entrega, repo_hoy_pospuesto from anon, authenticated;

-- SKU que vendieron al menos p_minimo unidades en los 7 días completos anteriores a p_hoy, con lo vendido en los
-- 28 días previos a esos. Devuelve un solo jsonb para no chocar con el tope de 1000 filas de la API.
create or replace function repo_hoy_ventas(p_hoy date, p_minimo integer default 10)
returns jsonb language sql stable security definer set search_path = public as $$
  with v as (
    select sku,
           coalesce(sum(cantidad) filter (where fecha >= p_hoy - 7), 0)::int as u7,
           coalesce(sum(cantidad) filter (where fecha < p_hoy - 7), 0)::int as u28
      from repo_ventas_items
     where estado = 'activa' and fecha >= p_hoy - 35 and fecha < p_hoy
     group by sku
  )
  select coalesce(jsonb_agg(jsonb_build_object('sku', sku, 'u7', u7, 'u28', u28)), '[]'::jsonb)
    from v where u7 >= p_minimo;
$$;
revoke all on function repo_hoy_ventas(date, integer) from public, anon, authenticated;
grant execute on function repo_hoy_ventas(date, integer) to service_role;
