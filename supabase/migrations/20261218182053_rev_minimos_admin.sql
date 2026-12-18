-- Precios mínimos desde el panel de administración de revendedores (18/12/2026, pedido del usuario).
-- Antes se cargaban a mano en rev_catalogo.precio_minimo. Ahora: pantalla «Precios mínimos» del admin, con carga de a uno
-- o pegando una lista (SKU + precio) y la lista de quiénes los incumplen. Cada cambio queda en rev_minimo_cambios.
-- El mínimo es para el PRECIO FINAL (con promoción): ver 20261218181639.

create table if not exists public.rev_minimo_cambios (
  id bigint generated always as identity primary key,
  sku text not null,
  antes numeric,
  despues numeric,
  por text,
  creado_at timestamptz not null default now()
);
create index if not exists rev_minimo_cambios_sku on public.rev_minimo_cambios (sku, creado_at desc);
alter table public.rev_minimo_cambios enable row level security;
revoke all on public.rev_minimo_cambios from anon, authenticated;

-- Productos del catálogo con su mínimo, para la pantalla del admin.
create or replace function public.rev_minimos_admin()
returns table(sku text, titulo text, proveedor text, categoria text, foto text, precio_sugerido numeric,
              precio_minimo numeric, minimo_por text, minimo_at timestamptz)
language sql stable security definer set search_path to 'public'
as $function$
  select c.sku,
         coalesce(i.titulo, r.nombre, p.producto),
         coalesce(r.proveedor_manual, r.proveedor_auto),
         coalesce(r.categoria_manual, r.categoria_auto, p.categoria),
         i.fotos ->> 0,
         i.precio_sugerido,
         c.precio_minimo,
         u.por, u.creado_at
  from public.rev_catalogo c
  left join public.rev_catalogo_info i on i.sku = c.sku
  left join public.cc_productos p on p.sku = c.sku
  left join public.repo_productos r on r.sku = c.sku
  left join lateral (select m.por, m.creado_at from public.rev_minimo_cambios m where m.sku = c.sku order by m.creado_at desc limit 1) u on true
  where public.rev_es_admin() and (c.habilitado or c.precio_minimo is not null)
  order by c.sku
$function$;
revoke execute on function public.rev_minimos_admin() from public, anon;
grant execute on function public.rev_minimos_admin() to authenticated, service_role;

-- Guarda mínimos: p_cambios = [{"sku": "...", "minimo": 12345 | null}] (null = sacar el mínimo). Solo administradores.
-- El SKU tiene que estar en el catálogo (no se crea nada). Devuelve cuántos cambió y los SKU que no encontró.
create or replace function public.rev_minimos_guardar(p_cambios jsonb)
returns jsonb
language plpgsql security definer set search_path to 'public'
as $function$
declare
  x jsonb; v_sku text; v_real text; v_min numeric; v_antes numeric; v_existe boolean;
  v_por text := coalesce(auth.jwt() ->> 'email', 'admin');
  v_guardados int := 0; v_iguales int := 0; v_no text[] := '{}';
begin
  if not public.rev_es_admin() then raise exception 'Sin permiso.'; end if;
  if jsonb_typeof(p_cambios) <> 'array' then raise exception 'Formato inválido.'; end if;
  if jsonb_array_length(p_cambios) > 3000 then raise exception 'Son demasiados de una vez (máximo 3.000).'; end if;
  for x in select * from jsonb_array_elements(p_cambios) loop
    v_sku := upper(btrim(x ->> 'sku'));
    if v_sku is null or v_sku = '' then continue; end if;
    v_min := case when x ? 'minimo' and jsonb_typeof(x -> 'minimo') = 'number' then round((x ->> 'minimo')::numeric) else null end;
    if v_min is not null and v_min <= 0 then raise exception 'El mínimo de % tiene que ser mayor a 0.', v_sku; end if;
    -- Primero el SKU tal cual (rápido, por clave); si no, sin distinguir mayúsculas.
    select true, c.sku, c.precio_minimo into v_existe, v_real, v_antes from public.rev_catalogo c where c.sku = btrim(x ->> 'sku');
    if v_existe is null then
      select true, c.sku, c.precio_minimo into v_existe, v_real, v_antes from public.rev_catalogo c where upper(c.sku) = v_sku limit 1;
    end if;
    if v_existe is null then v_no := v_no || v_sku; continue; end if;
    if v_antes is not distinct from v_min then v_iguales := v_iguales + 1; v_existe := null; continue; end if;
    update public.rev_catalogo c set precio_minimo = v_min, actualizado_at = now() where c.sku = v_real;
    insert into public.rev_minimo_cambios (sku, antes, despues, por) values (v_real, v_antes, v_min, v_por);
    v_guardados := v_guardados + 1;
    v_existe := null;
  end loop;
  return jsonb_build_object('guardados', v_guardados, 'sin_cambio', v_iguales, 'no_encontrados', to_jsonb(v_no));
end $function$;
revoke execute on function public.rev_minimos_guardar(jsonb) from public, anon;
grant execute on function public.rev_minimos_guardar(jsonb) to authenticated, service_role;
