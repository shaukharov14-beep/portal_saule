-- Аналитика продаж: история прошлых лет (база плана), себестоимость по SKU, маркетинговые затраты, настройки.
-- Хозяин всех этих данных — портал. Выполнять после 0003_profile.sql.

-- Настройки аналитики арендатора.
create table analytics_settings (
  tenant_id            uuid primary key references tenants(id),
  plan_growth_pct      numeric(6,2) not null default 20,   -- план = факт того же месяца прошлого года × (1 + %/100)
  amounts_include_vat  boolean not null default true,      -- суммы реализаций 1С в тенге включают НДС (вычитается по ставке товара)
  updated_at           timestamptz not null default now(),
  updated_by           uuid references profiles(user_id)
);

-- Продажи прошлых лет по контрагенту и месяцу (до появления реализаций на портале).
-- Если для контрагента и месяца есть строка здесь, она важнее реализаций из 1С.
create table sales_history (
  tenant_id        uuid not null references tenants(id),
  counterparty_id  uuid not null references counterparties(id),
  month            date not null check (extract(day from month) = 1),
  weight_kg        numeric(15,3) not null check (weight_kg >= 0),
  amount_kzt       numeric(15,2),
  uploaded_by      uuid references profiles(user_id),
  uploaded_at      timestamptz not null default now(),
  primary key (tenant_id, counterparty_id, month)
);

-- Плановая себестоимость единицы товара (в единице номенклатуры, тенге без НДС), действует с даты.
create table product_costs (
  tenant_id    uuid not null references tenants(id),
  product_id   uuid not null references products(id),
  valid_from   date not null,
  cost         numeric(15,2) not null check (cost >= 0),
  uploaded_by  uuid references profiles(user_id),
  uploaded_at  timestamptz not null default now(),
  primary key (tenant_id, product_id, valid_from)
);

-- Маркетинговые затраты на развитие контрагента: план (будут потрачены) или факт (потрачены).
-- Скидки по соглашениям сюда не вносятся: они уже уменьшают цену и выручку.
create table marketing_expenses (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references tenants(id),
  counterparty_id  uuid not null references counterparties(id),
  title            text not null,
  kind             text not null check (kind in ('bonus', 'listing', 'promo', 'tasting', 'event', 'pos', 'other')),
  period_from      date not null,
  period_to        date not null,
  amount_kzt       numeric(15,2) not null check (amount_kzt > 0),
  status           text not null default 'plan' check (status in ('plan', 'fact')),
  comment          text,
  created_by       uuid references profiles(user_id),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  deleted_at       timestamptz,
  check (period_to >= period_from)
);
create index marketing_expenses_cp on marketing_expenses (tenant_id, counterparty_id, period_from) where deleted_at is null;

-- Для отчётов по реализациям.
create index if not exists documents_kind_date on documents (tenant_id, kind, doc_date) where not deleted;

alter table analytics_settings enable row level security;
alter table sales_history enable row level security;
alter table product_costs enable row level security;
alter table marketing_expenses enable row level security;
