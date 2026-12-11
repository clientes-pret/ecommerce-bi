-- «Promociones»: en las campañas de ML (DEAL) hay un segundo precio, al menos 3 % más bajo, para compradores con
-- nivel alto de Mercado Puntos (ML rechaza igualarlo: LOYALTY_PRICE_DIFF_TOO_LOW). Se guarda y la promoción se
-- califica con ese precio (el peor caso); margen_general es el margen con el precio común.
alter table public.rev_promos add column if not exists precio_lealtad numeric, add column if not exists margen_general numeric;
