-- Ingreso de mercadería (17/12/2026): app aparte del depósito (reposicion/dashboard/ingreso/) para contar lo que
-- llega y sumarlo al stock de Ecomm-App sin pasarlo a mano. Lo escribe y lee solo la Edge Function `ingreso-api`
-- (service_role): RLS activado y sin políticas, como toda tabla nueva.
--
-- Un ingreso = lo que se contó de una vez (puede mezclar productos que ya existen, colores/medidas nuevos de un
-- producto que existe y productos totalmente nuevos) + las fotos del remito.
--   · existente       → se suma en Ecomm-App al confirmar (estado cargado / error / a_revisar).
--   · variante_nueva  → no existe en Ecomm-App (la API no crea productos ni variantes): queda 'pendiente_alta' hasta
--   · producto_nuevo     que alguien lo crea en Ecomm-App y se carga con un toque desde «Pendientes de alta».

create table if not exists ingresos (
  id            bigserial primary key,
  client_id     text not null unique,          -- lo genera el celular: reenviar el mismo ingreso no lo duplica
  quien         text not null,
  proveedor     text,
  creado_at     timestamptz not null default now(),
  cargado_at    timestamptz,                   -- cuando terminó de cargarse en Ecomm-App lo que existía
  estado        text not null default 'cargando' check (estado in ('cargando','cargado','con_errores')),
  fotos         text[] not null default '{}'   -- rutas en el bucket ingreso-fotos (remito)
);

create table if not exists ingreso_items (
  id              bigserial primary key,
  ingreso_id      bigint not null references ingresos(id) on delete cascade,
  tipo            text not null check (tipo in ('existente','variante_nueva','producto_nuevo')),
  sku             text,                         -- existente: el SKU de Ecomm-App; nuevo: el de la etiqueta si lo hay
  nombre          text not null,                -- descripción del producto
  variante        text,                         -- color/medida (para variante_nueva, lo que tiene de nuevo)
  codigo_madre    text,                         -- SKU madre de Ecomm-App (existente y variante_nueva)
  skus_conocidos  text[],                       -- variante_nueva: variantes que ya tenía el producto al contar
  cantidad        integer not null check (cantidad > 0),
  por_caja        integer,                      -- tamaño de caja con que se contó (solo informativo)
  foto            text,                         -- producto_nuevo / variante_nueva: foto del producto
  estado          text not null check (estado in ('a_cargar','cargado','error','a_revisar','pendiente_alta','cargado_alta','descartado')),
  sku_cargado     text,                         -- SKU de Ecomm-App en el que se sumó (en las altas, el que se eligió)
  ecomm_clave     text,                         -- Idempotency-Key usada
  ecomm_respuesta jsonb,
  stock_despues   integer,
  detalle         text,
  cargado_at      timestamptz,
  cargado_por     text
);

create index if not exists ingreso_items_ingreso on ingreso_items (ingreso_id);
create index if not exists ingreso_items_pendientes on ingreso_items (estado) where estado = 'pendiente_alta';

alter table ingresos enable row level security;
alter table ingreso_items enable row level security;
revoke all on ingresos, ingreso_items from anon, authenticated;

insert into storage.buckets (id, name, public) values ('ingreso-fotos', 'ingreso-fotos', false) on conflict do nothing;
