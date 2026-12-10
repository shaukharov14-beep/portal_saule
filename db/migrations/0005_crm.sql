-- CRM в блоке «Продажи»: этап работы с контрагентом, следующее действие, журнал касаний,
-- показатели территории по месяцам (АКБ, ОКБ, sell-out). Хозяин этих данных — портал.
-- Выполнять после 0003_profile.sql (от 0004_analytics.sql не зависит, порядок между ними не важен).

-- Карточка контрагента в CRM: этап воронки, ответственный, территория, следующее действие.
create table crm_accounts (
  counterparty_id   uuid primary key references counterparties(id),
  tenant_id         uuid not null references tenants(id),
  stage             text not null default 'active' check (stage in ('onboarding', 'active', 'growth', 'risk', 'pause')),
  owner_user_id     uuid references profiles(user_id),     -- ответственный менеджер фабрики
  territory         text,                                  -- город / область
  next_action       text,
  next_action_date  date,
  updated_at        timestamptz not null default now(),
  updated_by        uuid references profiles(user_id)
);

-- Журнал касаний: звонки, встречи, выезды, заметки, выполненные задачи.
create table crm_activities (
  id               bigserial primary key,
  tenant_id        uuid not null references tenants(id),
  counterparty_id  uuid not null references counterparties(id),
  kind             text not null check (kind in ('call', 'meeting', 'visit', 'message', 'note', 'task_done', 'stage')),
  body             text not null,
  created_by       uuid references profiles(user_id),
  created_at       timestamptz not null default now()
);
create index crm_activities_cp on crm_activities (counterparty_id, created_at desc);

-- Показатели территории за месяц.
--   ОКБ — общая клиентская база: все торговые точки на территории дистрибьютора;
--   АКБ — активная клиентская база: точки, купившие продукцию «Сауле» хотя бы раз за месяц;
--   sellout_amount — продажи дистрибьютора в точки за месяц (в валюте договора).
-- Средняя продажа в точку = sellout_amount / АКБ (считается при выводе, не хранится).
-- Пока sell-out не загружается (этап 6), показатели вводит менеджер; потом — из sellout_lines.
create table territory_stats (
  counterparty_id  uuid not null references counterparties(id),
  month            date not null check (extract(day from month) = 1),
  tenant_id        uuid not null references tenants(id),
  okb              integer check (okb >= 0),
  akb              integer not null check (akb >= 0),
  sellout_amount   numeric(15,2) check (sellout_amount >= 0),
  currency         text not null,
  comment          text,
  updated_at       timestamptz not null default now(),
  updated_by       uuid references profiles(user_id),
  primary key (counterparty_id, month)
);
create index territory_stats_month on territory_stats (tenant_id, month);

alter table crm_accounts enable row level security;
alter table crm_activities enable row level security;
alter table territory_stats enable row level security;
