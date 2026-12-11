-- «Promociones»: «Recibís aprox.» como lo muestra ML (precio − comisión y cargos − envío + aporte de ML).
alter table public.rev_promos add column if not exists recibe numeric;
