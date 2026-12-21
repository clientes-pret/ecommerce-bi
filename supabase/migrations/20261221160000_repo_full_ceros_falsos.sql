-- Full: corrige los 0 falsos de diciembre de 2026 en repo_stock_snapshot (auditoría del 21/12/2026).
-- Mercado Libre rechazaba tandas de 20 publicaciones y el sistema las guardaba en 0 (reposicion/core.py, ya corregido).
-- Criterio conservador: un 0 se corrige solo si está ENTRE dos lecturas con stock y la de después no es mayor que la
-- de antes. Si subió pudo haber quebrado de verdad y llegado un envío: no se toca. Se completa con la lectura de
-- después (la menor de las dos). Aplicar DESPUÉS de una corrida buena de daily_stock (usa la foto de hoy como cierre).
-- Todo lo cambiado queda en repo_full_ceros_corregidos y repo_full_quiebres_quitados, para poder deshacerlo.

create table if not exists public.repo_full_ceros_corregidos (
  fecha date not null, sku text not null, destino text not null,
  valor_anterior integer not null, valor_nuevo integer not null,
  corregido_at timestamptz not null default now(),
  primary key (fecha, sku, destino));
create table if not exists public.repo_full_quiebres_quitados (
  like public.repo_quiebre_historial, quitado_at timestamptz not null default now());
alter table public.repo_full_ceros_corregidos  enable row level security;
alter table public.repo_full_quiebres_quitados enable row level security;
revoke all on public.repo_full_ceros_corregidos, public.repo_full_quiebres_quitados from anon, authenticated;

with fotos as (
  select sku, fecha, 'full_pret'::text as destino, coalesce(stock_full_pret, 0) as q
    from repo_stock_snapshot where fecha >= date '2026-12-02'
  union all
  select sku, fecha, 'full_lavan', coalesce(stock_full_lavan, 0)
    from repo_stock_snapshot where fecha >= date '2026-12-02'
), grupos as (
  select *, count(*) filter (where q > 0) over (partition by sku, destino order by fecha) as g_antes,
            count(*) filter (where q > 0) over (partition by sku, destino order by fecha desc) as g_despues
    from fotos
), vecinos as (
  select fecha, sku, destino, q, max(q) over (partition by sku, destino, g_antes) as antes,
         max(q) over (partition by sku, destino, g_despues) as despues, g_antes, g_despues
    from grupos
)
insert into public.repo_full_ceros_corregidos (fecha, sku, destino, valor_anterior, valor_nuevo)
select fecha, sku, destino, 0, despues from vecinos
 where q = 0 and g_antes > 0 and g_despues > 0 and despues <= antes
on conflict do nothing;

update repo_stock_snapshot s set stock_full_pret = c.valor_nuevo
  from public.repo_full_ceros_corregidos c
 where c.destino = 'full_pret' and c.fecha = s.fecha and c.sku = s.sku and coalesce(s.stock_full_pret, 0) = 0;
update repo_stock_snapshot s set stock_full_lavan = c.valor_nuevo
  from public.repo_full_ceros_corregidos c
 where c.destino = 'full_lavan' and c.fecha = s.fecha and c.sku = s.sku and coalesce(s.stock_full_lavan, 0) = 0;

with quitados as (
  delete from repo_quiebre_historial h using public.repo_full_ceros_corregidos c
   where c.destino = h.destino and c.sku = h.sku and c.fecha = h.fecha_quiebre
  returning h.*
)
insert into public.repo_full_quiebres_quitados select q.*, now() from quitados q;
