-- Интеллект-карта «Портал КФС», оставшиеся пункты: новинки и правка заказа менеджером,
-- договор из анкеты с электронным подписанием (картинки подписи и печати). Акт сверки считается из данных 1С без новых таблиц.
-- Хозяин — портал. Выполнять после 0007_marketing_agreements.sql.

-- Новинка: менеджер отмечает товар, клиент видит отметку в каталоге, менеджер предлагает её при подтверждении заказа.
alter table products add column is_new boolean not null default false;

-- ───────── Договор из анкеты ─────────

-- Типовой договор фабрики: текст с полями {{...}}, которые подставляются из анкеты клиента и условий.
create table contract_templates (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenants(id),
  title       text not null,
  body        text not null,
  active      boolean not null default true,
  updated_at  timestamptz not null default now(),
  updated_by  uuid references profiles(user_id)
);

-- Реквизиты, подпись и печать фабрики (картинки PNG без фона).
create table factory_profile (
  tenant_id       uuid primary key references tenants(id),
  legal_name      text,
  city_name       text,              -- город заключения договора
  requisites      text,              -- БИН, адрес, банк — блоком, как в договоре
  director_name   text,
  director_position text,
  director_basis  text,
  sign_file_id    uuid references files(id),
  stamp_file_id   uuid references files(id),
  updated_at      timestamptz not null default now(),
  updated_by      uuid references profiles(user_id)
);

-- Подпись и печать клиента: загружает сам клиент в профиле.
alter table counterparty_profiles add column sign_file_id  uuid references files(id);
alter table counterparty_profiles add column stamp_file_id uuid references files(id);

create sequence if not exists portal_contract_seq;

-- Договор на портале: текст фиксируется при создании; подписание — сначала клиент, затем фабрика.
create table contract_drafts (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references tenants(id),
  counterparty_id    uuid not null references counterparties(id),
  number             text not null,
  template_id        uuid references contract_templates(id),
  title              text not null,
  body               text not null,                 -- текст с подставленными полями
  payment_terms      text not null,
  delivery_terms     text not null,
  status             text not null default 'draft' check (status in ('draft', 'client_signed', 'signed', 'cancelled')),
  client_signed_by   uuid references profiles(user_id),
  client_signed_at   timestamptz,
  client_sign_file_id  uuid references files(id),   -- подпись и печать на момент подписания
  client_stamp_file_id uuid references files(id),
  factory_signed_by  uuid references profiles(user_id),
  factory_signed_at  timestamptz,
  factory_sign_file_id  uuid references files(id),
  factory_stamp_file_id uuid references files(id),
  cancel_reason      text,
  original_received_at timestamptz,                 -- оригинал получен фабрикой (почта, курьер, водитель)
  created_by         uuid references profiles(user_id),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (tenant_id, number)
);
create index contract_drafts_cp on contract_drafts (counterparty_id, created_at desc);

alter table contract_templates enable row level security;
alter table factory_profile enable row level security;
alter table contract_drafts enable row level security;
