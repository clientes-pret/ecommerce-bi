-- Costo mayorista de revendedores: si Tienda Nube no tiene el costo de un SKU, se usa el de Ecomm-App
-- (pedido del usuario, 17/12/2026). Antes, 1.130 productos habilitados quedaban "a definir" y 931 tenían costo en
-- Ecomm-App: los que no están en Tienda Nube entraron al catálogo desde Ecomm-App sin costo, y otros tienen el costo
-- vacío en Tienda Nube. Medido el 17/12: en 7.515 SKU con los dos costos, el 97 % coincide (±2 %).
--
-- Tienda Nube sigue mandando cuando tiene costo. `costo_fuente` dice de dónde salió ('tn' o 'ecomm'):
--   - rev_contenido_sync.py (cada 6 h) reescribe el costo de Tienda Nube, vacío incluido: el trigger de
--     rev_catalogo_info completa el vacío con Ecomm-App, así no se pierde.
--   - Cuando cambia la lista de Ecomm-App (scorecard_costos_ecomapp, la actualiza la función scorecard-costos),
--     el trigger de esa tabla actualiza los SKU cuyo costo vino de Ecomm-App o siguen sin costo.

alter table public.rev_catalogo_info add column if not exists costo_fuente text;

create or replace function public.rev_costo_completar_ecomapp() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.costo is null or new.costo <= 0 then
    select e.costo into new.costo from public.scorecard_costos_ecomapp e where e.sku = new.sku;
    new.costo_fuente := case when new.costo > 0 then 'ecomm' end;
  elsif coalesce(current_setting('rev.costo_ecomm', true), '') = '1' then
    new.costo_fuente := 'ecomm'; -- lo escribe rev_costo_desde_lista_ecomapp() o la carga inicial de abajo
  else
    new.costo_fuente := 'tn';    -- cualquier otro costo con valor viene de Tienda Nube (rev_contenido_sync.py)
  end if;
  return new;
end $$;

drop trigger if exists rev_catalogo_info_costo_ecomapp on public.rev_catalogo_info;
create trigger rev_catalogo_info_costo_ecomapp
  before insert or update of costo on public.rev_catalogo_info
  for each row execute function public.rev_costo_completar_ecomapp();

create or replace function public.rev_costo_desde_lista_ecomapp() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform set_config('rev.costo_ecomm', '1', true);
  update public.rev_catalogo_info i
     set costo = new.costo
   where i.sku = new.sku
     and (i.costo is null or i.costo <= 0 or i.costo_fuente = 'ecomm')
     and i.costo is distinct from new.costo;
  perform set_config('rev.costo_ecomm', '', true);
  return null;
end $$;

drop trigger if exists scorecard_costos_ecomapp_a_revendedores on public.scorecard_costos_ecomapp;
create trigger scorecard_costos_ecomapp_a_revendedores
  after insert or update of costo on public.scorecard_costos_ecomapp
  for each row execute function public.rev_costo_desde_lista_ecomapp();

revoke all on function public.rev_costo_completar_ecomapp() from public, anon, authenticated;
revoke all on function public.rev_costo_desde_lista_ecomapp() from public, anon, authenticated;

-- Lo que ya hay: origen de los costos actuales y completar los vacíos.
-- (costo_fuente sola no dispara el trigger: este primer update solo marca el origen).
update public.rev_catalogo_info set costo_fuente = 'tn' where costo > 0 and costo_fuente is null;
select set_config('rev.costo_ecomm', '1', true);
update public.rev_catalogo_info i
   set costo = e.costo
  from public.scorecard_costos_ecomapp e
 where e.sku = i.sku and (i.costo is null or i.costo <= 0);
select set_config('rev.costo_ecomm', '', true);
