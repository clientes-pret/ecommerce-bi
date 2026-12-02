-- «Precios bajos»: guardar aparte lo que Mercado Libre cobra por las cuotas sin interés y el cargo fijo (son parte de
-- `cargo`), para mostrarlos separados de la comisión por vender.
alter table public.rev_precios_analisis add column if not exists cargo_cuotas numeric;
alter table public.rev_precios_analisis add column if not exists cargo_fijo numeric;
-- La campaña de cuotas con la que se pidió el cargo (null = la del tipo) y las etiquetas que trae la publicación.
alter table public.rev_precios_analisis add column if not exists campana_cuotas text;
alter table public.rev_precios_analisis add column if not exists ml_tags text[];
