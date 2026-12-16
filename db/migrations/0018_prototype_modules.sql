-- 0018: модули прототипа «пять ролей».
--   Обязательный ассортимент (MSL): список SKU для всех или для группы покупателей 1С (counterparties.channel).
--   Цели компании на квартал (каскад OKR → KPI): цель и три ключевых результата; цели менеджеров и дистрибьюторов
--     собираются из «Плана и KPI» (crm_plans).
--   Маркетинговый бюджет как % оборота: общий процент в настройках аналитики, у клиента — свой при необходимости.
--   Напоминания об оплате: журнал отправленных писем (одно напоминание каждого вида на реализацию).
-- Выполнять после 0017. Можно выполнять повторно.
set search_path to public;

create table if not exists public.msl_items (
  tenant_id   uuid not null references public.tenants(id),
  scope       text not null default '*',          -- '*' — для всех; иначе группа покупателей 1С (counterparties.channel)
  product_id  uuid not null references public.products(id),
  added_by    uuid references public.profiles(user_id),
  added_at    timestamptz not null default now(),
  primary key (tenant_id, scope, product_id)
);
alter table public.msl_items enable row level security;

create table if not exists public.company_goals (
  tenant_id       uuid not null references public.tenants(id),
  quarter         date not null check (extract(day from quarter) = 1 and extract(month from quarter) in (1, 4, 7, 10)),
  title           text not null,
  sellin_kg       numeric(15,3) check (sellin_kg >= 0),   -- КР 1: закупка у фабрики за квартал, кг
  msl_pct         numeric(5,2) check (msl_pct between 0 and 100),  -- КР 2: среднее выполнение MSL у клиентов, %
  active_clients  integer check (active_clients >= 0),    -- КР 3: клиентов с закупкой в квартале
  updated_at      timestamptz not null default now(),
  updated_by      uuid references public.profiles(user_id),
  primary key (tenant_id, quarter)
);
alter table public.company_goals enable row level security;

alter table public.analytics_settings add column if not exists mkt_budget_pct numeric(5,2) not null default 3
  check (mkt_budget_pct >= 0 and mkt_budget_pct <= 50);
alter table public.crm_accounts add column if not exists mkt_budget_pct numeric(5,2)
  check (mkt_budget_pct >= 0 and mkt_budget_pct <= 50);

create table if not exists public.payment_reminders (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id),
  counterparty_id  uuid not null references public.counterparties(id),
  document_id      uuid not null references public.documents(id),   -- реализация, по которой срок оплаты
  kind             text not null check (kind in ('before', 'due', 'overdue')),
  due_date         date not null,
  amount           numeric(15,2) not null,
  currency         text not null,
  sent_to          text[] not null default '{}',
  sent_at          timestamptz not null default now(),
  sent_by          uuid references public.profiles(user_id),       -- null — отправлено по расписанию
  error            text,
  unique (document_id, kind)
);
create index if not exists payment_reminders_cp on public.payment_reminders (tenant_id, counterparty_id, sent_at desc);
alter table public.payment_reminders enable row level security;
