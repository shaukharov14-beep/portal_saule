-- Этап 4: отгрузочные документы из заказа — инвойс, упаковочный лист, спецификация, CMR, ТТН.
-- Позиции, цены и покупатель берутся из заказа и анкеты; здесь — только то, чего в заказе нет:
-- данные рейса (машина, водитель, перевозчик, пломба), номера документов, условия поставки.

-- Реквизиты фабрики для документов: БИН, адрес, пункт погрузки, страна происхождения, код ТН ВЭД,
-- «Отпуск разрешил», банковские реквизиты по валютам. Пустые поля — значения из шаблонов Диаса.
alter table public.factory_profile add column if not exists docs jsonb not null default '{}'::jsonb;

create table if not exists public.order_shipping_docs (
  order_id    uuid primary key references public.orders(id) on delete cascade,
  tenant_id   uuid not null references public.tenants(id),
  data        jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now(),
  updated_by  uuid references public.profiles(user_id)
);

alter table public.order_shipping_docs enable row level security;
