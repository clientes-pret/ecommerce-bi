-- Ingreso de mercadería: borrar ingresos pasados (17/12/2026, pedido del usuario). Se marcan, no se borran: queda
-- registro de quién y cuándo. Si al borrar se eligió restar el stock, cada línea guarda cuándo se restó en Ecomm-App
-- (restado_at), así un reintento no resta dos veces.
alter table ingresos add column if not exists borrado_at timestamptz;
alter table ingresos add column if not exists borrado_por text;
alter table ingresos add column if not exists stock_restado boolean not null default false;
alter table ingreso_items add column if not exists restado_at timestamptz;
alter table ingreso_items add column if not exists restado_respuesta jsonb;
