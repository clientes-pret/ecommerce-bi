-- Unidades vendidas por revendedores en la ventana de 60 días (ya sumadas en vendido_deposito y en la velocidad de Depósito).
alter table public.repo_calculo_semanal add column if not exists unid_revendedores integer;
