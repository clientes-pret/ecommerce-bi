-- El revendedor puede cargar el código de barras de un producto cuando ML lo exige y no aceptó el generado (18/12/2026).
-- origen: 'generado' (lo arma rev-publicar) o 'revendedor' (lo cargó él; no se reemplaza solo).
-- Un código real es el mismo para todos los que venden ese producto: deja de ser único en toda la tabla y pasa a ser
-- único por revendedor (ML no deja usar el mismo código en dos productos de la misma cuenta).
alter table rev_gtin_generado add column if not exists origen text not null default 'generado'
  check (origen in ('generado', 'revendedor'));
alter table rev_gtin_generado drop constraint if exists rev_gtin_generado_gtin_key;
alter table rev_gtin_generado add constraint rev_gtin_generado_rev_gtin_key unique (revendedor_id, gtin);
alter table rev_gtin_generado drop constraint if exists rev_gtin_generado_gtin_check;
alter table rev_gtin_generado add constraint rev_gtin_generado_gtin_check check (gtin ~ '^([0-9]{8}|[0-9]{12,14})$');
