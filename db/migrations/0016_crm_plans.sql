-- План и KPI дистрибьютора в CRM: на месяц ставятся три цели —
--   sell-in (закупка у фабрики, кг; пусто — по правилу дашборда: тот же месяц прошлого года + % из настроек),
--   АКБ (активные торговые точки, шт.),
--   sell-out (вторичные продажи дистрибьютора в валюте его договора).
-- Факт: sell-in — отгрузки 1С / история продаж, АКБ и sell-out — загруженный sell-out или показатели территории в карточке.
-- Выполнять после 0015_contract_terms.sql. Можно выполнять повторно.
set search_path = public;

create table if not exists public.crm_plans (
  counterparty_id  uuid not null references public.counterparties(id),
  month            date not null check (extract(day from month) = 1),
  tenant_id        uuid not null references public.tenants(id),
  sellin_kg        numeric(15,3) check (sellin_kg >= 0),
  akb              integer check (akb >= 0),
  sellout_amount   numeric(15,2) check (sellout_amount >= 0),
  currency         text not null default 'KZT',
  updated_at       timestamptz not null default now(),
  updated_by       uuid references public.profiles(user_id),
  primary key (counterparty_id, month)
);
create index if not exists crm_plans_month on public.crm_plans (tenant_id, month);
alter table public.crm_plans enable row level security;
