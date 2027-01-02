-- Ventas de revendedores sin precio mayorista: se toma el del mismo producto en otro color (pedido del usuario, 2/1/2027).
-- Pasaba con SKU que ya no están en Tienda Nube (K-DUBAI3AZUL): la venta quedaba «a definir» y no se cobraba.
--
-- «Mismo producto» = mismo SKU sin las letras finales del color (K-DUBAI3 + AZUL). Solo se usa si hay 2 colores o más con
-- costo y al menos el 80 % coincide. Medido el 2/1/2027 escondiendo el costo de cada uno: 5.355 exactos de 5.523 (97 %).
create or replace function public.rev_costo_otro_color(p_sku text)
returns numeric language sql stable security definer set search_path to 'public' as $$
  with base as (select regexp_replace(upper(p_sku), '[A-ZÑ]+$', '') b where upper(p_sku) ~ '[0-9][A-ZÑ]{3,}$'),
  h as (select i.costo from public.rev_catalogo_info i, base
         where i.costo > 0 and i.sku <> p_sku and upper(i.sku) ~ '[0-9][A-ZÑ]{3,}$'
           and regexp_replace(upper(i.sku), '[A-ZÑ]+$', '') = base.b),
  m as (select mode() within group (order by costo desc) costo, count(*) n from h)
  select m.costo from m where m.n >= 2 and (select count(*) from h where h.costo = m.costo) >= 0.8 * m.n
$$;
revoke all on function public.rev_costo_otro_color(text) from public, anon, authenticated;

create or replace function public.rev_ordenes_precio_mayorista()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if new.precio_mayorista is null then
    select public.rev_precio_mayorista_sku(i.sku, i.costo, new.revendedor_id) into new.precio_mayorista
      from public.rev_catalogo_info i where i.sku = new.sku;
  end if;
  if new.precio_mayorista is null then
    new.precio_mayorista := public.rev_precio_mayorista_sku(new.sku, public.rev_costo_otro_color(new.sku), new.revendedor_id);
  end if;
  return new;
end $$;

create or replace function public.rev_ordenes_costo()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if new.costo_unitario is null then
    select i.costo into new.costo_unitario from public.rev_catalogo_info i where i.sku = new.sku and i.costo > 0;
  end if;
  if new.costo_unitario is null then
    new.costo_unitario := public.rev_costo_otro_color(new.sku);
  end if;
  return new;
end $$;
