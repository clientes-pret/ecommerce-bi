-- Reposición con foco en la web (Tienda Nube Pret a Home), para el equipo de Marketing.
-- La calcula reposicion/mkt_reposicion.py con las fórmulas de core.py pero SOLO con ventas de Tienda Nube Pret (canal tn_pret).
-- Pantalla: reposicion/dashboard/marketing/reposicion.html.

-- 1) Resultado del cálculo: una fila por SKU con ventas web en los últimos 60 días (la escribe el job con service_role).
create table if not exists mkt_reposicion (
  sku text primary key,
  product_id bigint,
  producto text,
  variante text,
  categoria text,
  marca text,
  imagen text,
  handle text,
  stock integer not null default 0,              -- depósito, el que ve la web
  u60 integer not null default 0,                -- unidades vendidas en la web (Tienda Nube Pret) en 60 / 30 / 7 días
  u30 integer not null default 0,
  u7 integer not null default 0,
  vel_diaria numeric,
  vel_semanal numeric,
  dias_quiebre integer,                          -- stock ÷ velocidad (null si no hay velocidad)
  fecha_quiebre date,
  agotado_desde date,                            -- primer día de la racha de stock 0 (null = ya estaba en 0 al empezar el historial)
  alerta text not null check (alerta in ('sin_stock','critico','bajo','ok','sin_ventas')),
  a_reponer integer not null default 0,          -- velocidad web × cobertura − stock
  cobertura_dias integer,
  fuera_de_temporada boolean not null default false,
  -- Lo que dice la reposición general (todos los canales) de ese mismo SKU, para comparar.
  gen_vel_diaria numeric,
  gen_a_reponer integer,
  gen_dias_quiebre integer,
  gen_alerta text,
  actualizado_at timestamptz not null default now()
);
create index if not exists mkt_reposicion_alerta on mkt_reposicion (alerta, u30 desc);

alter table mkt_reposicion enable row level security;
drop policy if exists mkt_reposicion_lectura on mkt_reposicion;
create policy mkt_reposicion_lectura on mkt_reposicion for select to authenticated using (mkt_rol() is not null);
revoke all on mkt_reposicion from anon;
grant select on mkt_reposicion to authenticated;
grant select, insert, update, delete on mkt_reposicion to service_role;

-- 2) Tareas de reposición: "Pedir reposición" crea una tarea de tipo 'reposicion' asociada a un SKU.
alter table mkt_tareas add column if not exists sku text;
alter table mkt_tareas drop constraint if exists mkt_tareas_tipo_check;
alter table mkt_tareas add constraint mkt_tareas_tipo_check check (tipo in ('fotos','precio','publicidad','titulo','reposicion','otro'));
create index if not exists mkt_tareas_sku on mkt_tareas (sku) where sku is not null;

-- 3) Lo que lee la pantalla: el cálculo + lo que ya se pidió al proveedor para el depósito + la tarea abierta del SKU.
--    Lo pedido sale de repo_pedido_items (que el rol de Marketing no puede leer directo): líneas de depósito sin recibir de
--    pedidos no cancelados, sin las reemplazadas ni movidas de proveedor. Los pedidos en bultos no se pueden pasar a unidades:
--    se avisan aparte (pedido_bultos) y no suman.
create or replace function mkt_reposicion_tablero()
returns table (
  sku text, product_id bigint, producto text, variante text, categoria text, marca text, imagen text, handle text,
  stock integer, u60 integer, u30 integer, u7 integer, vel_diaria numeric, vel_semanal numeric,
  dias_quiebre integer, fecha_quiebre date, agotado_desde date, alerta text, a_reponer integer, cobertura_dias integer,
  fuera_de_temporada boolean,
  gen_vel_diaria numeric, gen_a_reponer integer, gen_dias_quiebre integer, gen_alerta text,
  pedido_unidades bigint, pedido_bultos boolean, pedido_desde date, pedido_oc bigint,
  tarea_id bigint, tarea_estado text, tarea_nota text, actualizado_at timestamptz
)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if mkt_rol() is null then raise exception 'Sin permiso'; end if;
  return query
  with ped as (
    select i.sku,
           sum(case when p.unidad_medida = 'unidades' then greatest(i.cantidad_pedida - i.cantidad_recibida, 0) else 0 end)::bigint as un,
           bool_or(p.unidad_medida = 'bultos') as bultos,
           min((p.creado_at at time zone 'America/Argentina/Buenos_Aires')::date) as desde,
           min(p.id) as oc
    from repo_pedido_items i
    join repo_pedidos p on p.id = i.pedido_id
    where i.destino = 'deposito' and not i.recibido_completo and i.reemplazado_por is null and i.movido_a is null and p.estado <> 'cancelado'
    group by i.sku
  ), tk as (
    select distinct on (t.sku) t.sku, t.id, t.estado, t.nota
    from mkt_tareas t where t.tipo = 'reposicion' and t.estado <> 'hecho' and t.sku is not null
    order by t.sku, t.created_at desc
  )
  select r.sku, r.product_id, r.producto, r.variante, r.categoria, r.marca, r.imagen, r.handle,
         r.stock, r.u60, r.u30, r.u7, r.vel_diaria, r.vel_semanal,
         r.dias_quiebre, r.fecha_quiebre, r.agotado_desde, r.alerta, r.a_reponer, r.cobertura_dias, r.fuera_de_temporada,
         r.gen_vel_diaria, r.gen_a_reponer, r.gen_dias_quiebre, r.gen_alerta,
         coalesce(ped.un, 0), coalesce(ped.bultos, false), ped.desde, ped.oc,
         tk.id, tk.estado, tk.nota, r.actualizado_at
  from mkt_reposicion r
  left join ped on ped.sku = r.sku
  left join tk on tk.sku = r.sku
  order by r.u30 desc, r.sku;
end $$;
revoke execute on function mkt_reposicion_tablero() from public, anon;
grant execute on function mkt_reposicion_tablero() to authenticated;
