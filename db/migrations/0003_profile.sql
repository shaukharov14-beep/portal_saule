-- Профиль контрагента: анкета компании, контакты пользователя, файлы (договоры, доп. соглашения).
-- Хозяин этих данных — портал. Выполнять после 0002_portal.sql.

-- Анкета компании. Наименование и БИН в counterparties приходят из 1С и здесь не меняются;
-- анкета — то, что заполняет сам контрагент (реквизиты для договоров и инвойсов).
create table counterparty_profiles (
  counterparty_id    uuid primary key references counterparties(id),
  tenant_id          uuid not null references tenants(id),
  legal_name         text,          -- полное наименование с организационно-правовой формой
  bin                text,          -- БИН / ИИН / ИНН
  vat_certificate    text,          -- свидетельство по НДС (серия, номер, дата)
  legal_address      text,
  actual_address     text,
  bank_name          text,
  bank_bik           text,          -- БИК / SWIFT
  bank_account       text,          -- ИИК / IBAN / расчётный счёт
  kbe                text,
  founder_name       text,          -- ФИО учредителя (учредителей)
  director_name      text,          -- ФИО первого руководителя
  director_position  text,
  director_basis     text,          -- действует на основании (Устава, доверенности)
  company_phone      text,
  company_email      text,
  website            text,
  updated_at         timestamptz not null default now(),
  updated_by         uuid references profiles(user_id)
);

-- Должность пользователя портала (ФИО, телефон, email уже есть в profiles).
alter table profiles add column position text;

-- Файлы контрагента: договоры, доп. соглашения, прочее. Сами байты — в files.
create table counterparty_files (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references tenants(id),
  counterparty_id  uuid not null references counterparties(id),
  file_id          uuid not null references files(id),
  category         text not null check (category in ('contract', 'supplement', 'other')),
  title            text not null,
  doc_number       text,
  doc_date         date,
  uploaded_by      uuid references profiles(user_id),
  created_at       timestamptz not null default now(),
  deleted_at       timestamptz,
  deleted_by       uuid references profiles(user_id)
);
create index counterparty_files_cp on counterparty_files (counterparty_id, created_at desc) where deleted_at is null;
create index counterparty_files_file on counterparty_files (file_id);

alter table counterparty_profiles enable row level security;
alter table counterparty_files enable row level security;
