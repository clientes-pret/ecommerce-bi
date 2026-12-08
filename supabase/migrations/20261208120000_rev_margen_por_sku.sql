-- Margen mayorista PROPIO por producto (8/12/2026, pedido del usuario): cuando un costo baja, poder quedarse esa baja como
-- ganancia en vez de trasladarla al revendedor. Ej.: costo $5.000 y margen propio 60 % → el revendedor ve $8.000.
-- Precio mayorista = costo × (1 + margen), donde el margen es el del SKU si tiene; si no, el del revendedor; si no, el
-- general. El del SKU vale para TODOS los revendedores. Las ventas ya registradas no cambian (rev_ordenes lo guarda).

create table if not exists public.rev_margen_sku (
  sku text primary key,
  margen numeric not null check (margen between 0 and 500),
  actualizado_at timestamptz not null default now(),
  actualizado_por uuid default auth.uid()
);
-- Nadie la lee ni la escribe directo: solo las funciones de abajo (de estos márgenes se deduce el costo).
alter table public.rev_margen_sku enable row level security;
revoke all on public.rev_margen_sku from anon, authenticated;
grant all on public.rev_margen_sku to service_role;

create or replace function public.rev_precio_mayorista_sku(p_sku text, p_costo numeric, p_rev bigint) returns numeric
language sql stable security definer set search_path = public as $$
  select case when p_costo is null or p_costo <= 0 then null
              else round(p_costo * (1 + coalesce((select m.margen from public.rev_margen_sku m where m.sku = p_sku),
                                                 public.rev_margen_de(p_rev)) / 100)) end
$$;
revoke all on function public.rev_precio_mayorista_sku(text, numeric, bigint) from public, anon, authenticated;
grant execute on function public.rev_precio_mayorista_sku(text, numeric, bigint) to service_role;

-- Cada venta nueva guarda el precio con el margen del producto.
create or replace function public.rev_ordenes_precio_mayorista() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.precio_mayorista is null then
    select public.rev_precio_mayorista_sku(i.sku, i.costo, new.revendedor_id) into new.precio_mayorista
      from public.rev_catalogo_info i where i.sku = new.sku;
  end if;
  return new;
end $$;

-- Catálogo del portal: igual que en 20261125130000, sumando el margen del SKU (con join, sin función por fila).
create or replace function public.rev_catalogo_listar()
returns table (sku text, titulo text, color text, medida text, categoria text, foto text, stock_ofrecido integer,
               precio_mayorista numeric, precio_sugerido numeric, precio_minimo numeric, ya_publicado boolean)
language sql stable security definer set search_path = public as $$
  with yo as materialized (
    select q.id, q.admin, public.rev_colchon_de(q.id) as colchon, public.rev_margen_de(q.id) as margen
    from (select public.rev_mi_id() as id, public.rev_es_admin() as admin) q
  ), mias as materialized (
    select distinct x.sku from public.rev_publicaciones x, yo where x.revendedor_id = yo.id and x.sku is not null
  )
  select c.sku,
         coalesce(i.titulo, r.nombre, p.producto),
         p.color, p.medida,
         coalesce(r.categoria_manual, r.categoria_auto, p.categoria),
         i.fotos ->> 0,
         case when s.stock_ecomm is null then 0
              else greatest(0, s.stock_ecomm - greatest(0, coalesce(c.colchon_override, yo.colchon))) end,
         case when i.costo is null or i.costo <= 0 then null
              else round(i.costo * (1 + coalesce(ms.margen, yo.margen) / 100)) end,
         i.precio_sugerido,
         c.precio_minimo,
         m.sku is not null
  from public.rev_catalogo c
  cross join yo
  left join public.rev_stock_ofrecido s on s.sku = c.sku
  left join public.rev_catalogo_info i on i.sku = c.sku
  left join public.rev_margen_sku ms on ms.sku = c.sku
  left join public.cc_productos p on p.sku = c.sku
  left join public.repo_productos r on r.sku = c.sku
  left join mias m on m.sku = c.sku
  where c.habilitado and (yo.id is not null or yo.admin)
  order by c.sku
$$;

create or replace function public.rev_catalogo_detalle(p_skus text[])
returns table (sku text, titulo text, descripcion text, fotos jsonb, color text, medida text, categoria text, stock_ofrecido integer,
               precio_mayorista numeric, precio_sugerido numeric, precio_minimo numeric)
language sql stable security definer set search_path = public as $$
  select c.sku,
         coalesce(i.titulo, r.nombre, p.producto),
         i.descripcion,
         coalesce(i.fotos, '[]'::jsonb),
         p.color, p.medida,
         coalesce(r.categoria_manual, r.categoria_auto, p.categoria),
         public.rev_ofrecido_de(s.stock_ecomm, c.colchon_override, public.rev_mi_id()),
         public.rev_precio_mayorista_sku(c.sku, i.costo, public.rev_mi_id()),
         i.precio_sugerido,
         c.precio_minimo
  from public.rev_catalogo c
  left join public.rev_stock_ofrecido s on s.sku = c.sku
  left join public.rev_catalogo_info i on i.sku = c.sku
  left join public.cc_productos p on p.sku = c.sku
  left join public.repo_productos r on r.sku = c.sku
  where c.habilitado and c.sku = any (p_skus) and (public.rev_mi_id() is not null or public.rev_es_admin())
  order by c.sku
  limit 1000
$$;

-- Pantalla de Administración. Muestra el costo: pide el sistema Gestión (no alcanza con tener Revendedores).
-- Sin texto → los productos con margen propio. Con texto → los del catálogo que tengan TODAS las palabras.
create or replace function public.rev_admin_margen_sku_listar(p_texto text default '')
returns table (sku text, titulo text, color text, medida text, costo numeric, margen_general numeric, margen_sku numeric, total bigint)
language sql stable security definer set search_path = public as $$
  with palabras as (
    select w from regexp_split_to_table(lower(trim(coalesce(p_texto, ''))), '\s+') w where w <> ''
  ), todo as (
    select c.sku, coalesce(i.titulo, r.nombre, p.producto) as titulo, p.color, p.medida, i.costo, m.margen as margen_sku
    from public.rev_catalogo c
    left join public.rev_catalogo_info i on i.sku = c.sku
    left join public.rev_margen_sku m on m.sku = c.sku
    left join public.cc_productos p on p.sku = c.sku
    left join public.repo_productos r on r.sku = c.sku
    where public.tiene_sistema('gestion') and (c.habilitado or m.sku is not null)
  )
  select t.sku, t.titulo, t.color, t.medida, t.costo, public.rev_margen(), t.margen_sku, count(*) over ()
  from todo t
  where case when exists (select 1 from palabras)
             then not exists (select 1 from palabras where strpos(lower(concat_ws(' ', t.sku, t.titulo, t.color, t.medida)), w) = 0)
             else t.margen_sku is not null end
  order by t.sku
  limit 500
$$;

-- p_margen null = quitar el margen propio (vuelve al normal).
create or replace function public.rev_admin_margen_sku_guardar(p_skus text[], p_margen numeric)
returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if not coalesce(public.tiene_sistema('gestion'), false) then raise exception 'No tenés permiso para cambiar márgenes.'; end if;
  if p_margen is null then
    delete from public.rev_margen_sku where sku = any (p_skus);
  else
    if p_margen < 0 or p_margen > 500 then raise exception 'El margen tiene que estar entre 0 y 500 %%.'; end if;
    insert into public.rev_margen_sku (sku, margen)
      select c.sku, p_margen from public.rev_catalogo c where c.sku = any (p_skus)
      on conflict (sku) do update set margen = excluded.margen, actualizado_at = now(), actualizado_por = auth.uid();
  end if;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.rev_admin_margen_sku_listar(text), public.rev_admin_margen_sku_guardar(text[], numeric) from public, anon;
grant execute on function public.rev_admin_margen_sku_listar(text), public.rev_admin_margen_sku_guardar(text[], numeric) to authenticated;
