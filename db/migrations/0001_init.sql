-- Портал контрагентов КФ «Сауле»: базовая схема (MVP)
-- Postgres 15+. Каждая таблица несёт tenant_id: схема рассчитана на несколько производителей.

-- ───────────────────────── Арендаторы и доступ ─────────────────────────

create table tenants (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  created_at  timestamptz not null default now()
);

-- Токены для обмена с 1С. Хранится только sha256-хеш, сам токен показывается один раз при выпуске.
create table integration_tokens (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenants(id),
  name        text not null,
  token_hash  text not null unique,
  created_at  timestamptz not null default now(),
  revoked_at  timestamptz
);

-- ───────────────────────── Справочники (хозяин — 1С) ─────────────────────────

create table counterparties (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references tenants(id),
  guid_1c         text not null,
  name            text not null,
  bin             text,
  country         text,
  manager_guid_1c text,               -- ответственный менеджер в 1С
  deleted         boolean not null default false,
  updated_at      timestamptz not null default now(),
  unique (tenant_id, guid_1c)
);

-- Пользователи портала: менеджеры фабрики и сотрудники контрагентов.
create table profiles (
  user_id         uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references tenants(id),
  role            text not null check (role in ('admin', 'manager', 'client')),
  counterparty_id uuid references counterparties(id),
  client_role     text check (client_role in ('owner', 'buyer', 'accountant')),
  full_name       text not null,
  phone           text,
  email           text,
  guid_1c         text,               -- для менеджеров: GUID пользователя/физлица в 1С
  active          boolean not null default true,
  created_at      timestamptz not null default now(),
  check ((role = 'client') = (counterparty_id is not null))
);

create table price_types (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenants(id),
  guid_1c     text not null,
  name        text not null,
  currency    text not null,
  updated_at  timestamptz not null default now(),
  unique (tenant_id, guid_1c)
);

create table contracts (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references tenants(id),
  guid_1c            text not null,
  counterparty_id    uuid not null references counterparties(id),
  number             text not null,
  contract_date      date,
  currency           text not null,
  price_type_id      uuid references price_types(id),
  payment_delay_days integer not null default 0,
  credit_limit       numeric(15,2),          -- null = лимит не установлен
  active             boolean not null default true,
  incoterms          text,
  delivery_point     text,
  updated_at         timestamptz not null default now(),
  unique (tenant_id, guid_1c)
);

create table products (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references tenants(id),
  guid_1c        text not null,
  sku            text,
  name           text not null,
  group_guid_1c  text,
  group_name     text,
  unit           text not null default 'шт',
  pack_qty       numeric(12,3),             -- вложение в коробку
  weight_net     numeric(12,3),             -- кг
  weight_gross   numeric(12,3),             -- кг
  barcode        text,
  vat_rate       numeric(5,2),
  active         boolean not null default true,
  image_path     text,                      -- фото загружается на портале
  updated_at     timestamptz not null default now(),
  unique (tenant_id, guid_1c)
);

create table prices (
  id             bigserial primary key,
  tenant_id      uuid not null references tenants(id),
  price_type_id  uuid not null references price_types(id),
  product_id     uuid not null references products(id),
  price          numeric(15,2) not null check (price >= 0),
  valid_from     date not null,
  unique (tenant_id, price_type_id, product_id, valid_from)
);
create index prices_lookup on prices (price_type_id, product_id, valid_from desc);

create table currency_rates (
  tenant_id   uuid not null references tenants(id),
  currency    text not null,
  rate_date   date not null,
  rate        numeric(15,6) not null check (rate > 0),
  multiplier  integer not null default 1 check (multiplier > 0),
  primary key (tenant_id, currency, rate_date)
);

-- ───────────────────────── Файлы ─────────────────────────
-- На сервере файл лежит на диске (storage_path относительно FILES_DIR), в тестах — прямо в таблице (data).

create table files (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenants(id),
  name          text not null,
  mime          text not null default 'application/pdf',
  size_bytes    integer not null,
  storage_path  text,
  data          bytea,
  created_at    timestamptz not null default now(),
  check (storage_path is not null or data is not null)
);

-- ───────────────────────── Соглашения о скидках (хозяин — портал) ─────────────────────────

create table agreements (
  id                   uuid primary key default gen_random_uuid(),
  tenant_id            uuid not null references tenants(id),
  number               text not null,
  counterparty_id      uuid not null references counterparties(id),
  kind                 text not null default 'discount' check (kind in ('discount')),
  scope                text not null check (scope in ('sku', 'group', 'all')),
  value_pct            numeric(5,2) not null check (value_pct > 0 and value_pct < 100),
  valid_from           date not null,
  valid_to             date not null,
  status               text not null default 'draft' check (status in
                         ('draft', 'sent', 'counter', 'accepted_one', 'agreed', 'rejected', 'cancelled')),
  initiator            text not null check (initiator in ('client', 'factory')),
  client_accepted_at   timestamptz,
  factory_accepted_at  timestamptz,
  cancelled_from       date,             -- отмена фабрикой: с этой даты не действует
  created_at           timestamptz not null default now(),
  unique (tenant_id, number),
  check (valid_to >= valid_from)
);

create table agreement_contracts (
  agreement_id  uuid not null references agreements(id) on delete cascade,
  contract_id   uuid not null references contracts(id),
  primary key (agreement_id, contract_id)
);

create table agreement_items (
  id             bigserial primary key,
  agreement_id   uuid not null references agreements(id) on delete cascade,
  product_id     uuid references products(id),
  group_guid_1c  text,
  check ((product_id is null) <> (group_guid_1c is null))
);

create table agreement_messages (
  id                 bigserial primary key,
  agreement_id       uuid not null references agreements(id) on delete cascade,
  author_user_id     uuid references profiles(user_id),
  action             text not null check (action in ('propose', 'counter', 'accept', 'reject', 'cancel', 'comment')),
  proposed_pct       numeric(5,2),
  proposed_from      date,
  proposed_to        date,
  body               text,
  created_at         timestamptz not null default now()
);

-- ───────────────────────── Заказы (хозяин — портал) ─────────────────────────

create sequence order_number_seq;

create table orders (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references tenants(id),
  number             text not null default
                       'P-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('order_number_seq')::text, 6, '0'),
  counterparty_id    uuid not null references counterparties(id),
  contract_id        uuid not null references contracts(id),
  currency           text not null,
  order_date         date not null default current_date,
  status             text not null default 'draft' check (status in
                       ('draft', 'submitted', 'needs_approval', 'confirmed', 'invoiced',
                        'shipped', 'closed', 'rejected', 'cancelled')),
  payment_status     text not null default 'unpaid' check (payment_status in ('unpaid', 'partial', 'paid')),
  total              numeric(15,2) not null default 0,
  paid_amount        numeric(15,2) not null default 0,
  comment            text,
  approval_reason    text,            -- почему заказ ушёл на согласование (лимит, просрочка)
  created_by         uuid references profiles(user_id),
  confirmed_by       uuid references profiles(user_id),
  confirmed_at       timestamptz,
  -- счёт из 1С
  invoice_guid_1c    text,
  invoice_number     text,
  invoice_date       date,
  invoice_amount     numeric(15,2),
  -- ошибка обмена: пока заполнена, заказ не отдаётся в 1С
  exchange_error_code     text,
  exchange_error_message  text,
  exchange_attempts       integer not null default 0,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (tenant_id, number),
  unique (tenant_id, invoice_guid_1c)
);
create index orders_pending on orders (tenant_id, status) where status = 'confirmed';

create table order_lines (
  id             bigserial primary key,
  order_id       uuid not null references orders(id) on delete cascade,
  line_no        integer not null,
  product_id     uuid not null references products(id),
  qty            numeric(15,3) not null check (qty > 0),
  base_price     numeric(15,2) not null,
  discount_pct   numeric(5,2) not null default 0,
  price          numeric(15,2) not null,
  amount         numeric(15,2) not null,
  agreement_id   uuid references agreements(id),
  unique (order_id, line_no)
);

create table order_status_history (
  id          bigserial primary key,
  order_id    uuid not null references orders(id) on delete cascade,
  status      text not null,
  actor       text not null,          -- 'client:<uuid>' | 'manager:<uuid>' | '1c' | 'system'
  comment     text,
  created_at  timestamptz not null default now()
);

-- ───────────────────────── Документы, оплаты, сальдо (хозяин — 1С, кроме спецификаций) ─────────────────────────

create table documents (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references tenants(id),
  kind             text not null check (kind in
                     ('invoice', 'shipment', 'ttn', 'spec', 'spec_final',
                      'commercial_invoice', 'packing_list', 'esf', 'snt')),
  guid_1c          text,
  number           text,
  doc_date         date,
  order_id         uuid references orders(id),
  counterparty_id  uuid references counterparties(id),
  contract_id      uuid references contracts(id),
  invoice_guid_1c  text,               -- для отгрузок, ЭСФ, СНТ: счёт-основание
  amount           numeric(15,2),
  currency         text,
  status           text,               -- для ЭСФ/СНТ: статус в ИС ЭСФ
  file_id          uuid references files(id),
  deleted          boolean not null default false,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create unique index documents_guid on documents (tenant_id, kind, guid_1c) where guid_1c is not null;
create index documents_order on documents (order_id);

-- Строки отгрузок: основа отчётов по первичным продажам.
create table shipment_lines (
  id           bigserial primary key,
  document_id  uuid not null references documents(id) on delete cascade,
  product_id   uuid not null references products(id),
  qty          numeric(15,3) not null,
  price        numeric(15,2) not null,
  amount       numeric(15,2) not null
);

create table payments (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references tenants(id),
  guid_1c          text not null,
  pay_date         date not null,
  counterparty_id  uuid not null references counterparties(id),
  contract_id      uuid not null references contracts(id),
  invoice_guid_1c  text,
  amount           numeric(15,2) not null,
  currency         text not null,
  purpose          text,
  deleted          boolean not null default false,
  updated_at       timestamptz not null default now(),
  unique (tenant_id, guid_1c)
);
create index payments_invoice on payments (tenant_id, invoice_guid_1c);

-- Сальдо взаиморасчётов: последний снимок по договору (счета 1210 / 3510).
create table balances (
  tenant_id     uuid not null references tenants(id),
  contract_id   uuid not null references contracts(id),
  as_of         timestamptz not null,
  currency      text not null,
  debt          numeric(15,2) not null default 0,
  advance       numeric(15,2) not null default 0,
  overdue       numeric(15,2) not null default 0,
  debt_kzt      numeric(15,2),
  advance_kzt   numeric(15,2),
  overdue_kzt   numeric(15,2),
  primary key (tenant_id, contract_id)
);

-- Нумерация спецификаций по каждому договору.
create table spec_counters (
  contract_id  uuid primary key references contracts(id),
  last_no      integer not null default 0
);

-- ───────────────────────── Sell-out (хозяин — портал) ─────────────────────────

create table sku_mappings (
  tenant_id        uuid not null references tenants(id),
  counterparty_id  uuid not null references counterparties(id),
  external_code    text not null,
  product_id       uuid not null references products(id),
  primary key (counterparty_id, external_code)
);

create table sellout_uploads (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references tenants(id),
  counterparty_id  uuid not null references counterparties(id),
  period_from      date not null,
  period_to        date not null,
  file_id          uuid references files(id),
  status           text not null default 'uploaded' check (status in ('uploaded', 'mapping', 'done', 'failed')),
  uploaded_by      uuid references profiles(user_id),
  created_at       timestamptz not null default now()
);

create table sellout_lines (
  id             bigserial primary key,
  upload_id      uuid not null references sellout_uploads(id) on delete cascade,
  external_code  text,
  product_id     uuid references products(id),
  outlet         text,
  region         text,
  qty            numeric(15,3),
  amount         numeric(15,2),
  stock_qty      numeric(15,3)
);

-- ───────────────────────── Журнал обмена ─────────────────────────

create table exchange_log (
  id           bigserial primary key,
  tenant_id    uuid not null references tenants(id),
  direction    text not null check (direction in ('in', 'out')),   -- in = из 1С на портал
  endpoint     text not null,
  object_guid  text,
  result       text not null check (result in ('ok', 'error')),
  error_code   text,
  message      text,
  created_at   timestamptz not null default now()
);
create index exchange_log_recent on exchange_log (tenant_id, created_at desc);
