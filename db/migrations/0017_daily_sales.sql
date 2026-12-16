-- 0017: продажи по дням (sell-in day to day).
-- Строка sales_lines теперь — контрагент × товар × день (by_day = true) или, как раньше, за целый месяц
-- (by_day = false, day = 1-е число): помесячные отчёты 1С, загруженные до этой миграции.
-- Источник строки: 'exchange' — реализации, пришедшие по обмену с 1С (пересчитываются при каждой реализации),
-- 'report' — «Отчёт о реализации товаров» 1С, загруженный файлом (ручной шлюз при сбое обмена и история).
-- Дни, за которые загружен отчёт, записаны в sales_report_days: обмен их не перезаписывает.
-- Выполнять после 0016.

set search_path to public;

alter table sales_lines add column if not exists day date;
update sales_lines set day = month where day is null;
alter table sales_lines alter column day set not null;
alter table sales_lines add column if not exists by_day boolean not null default false;
alter table sales_lines add column if not exists source text not null default 'report';
alter table sales_lines drop constraint if exists sales_lines_source_check;
alter table sales_lines add constraint sales_lines_source_check check (source in ('report', 'exchange'));
alter table sales_lines drop constraint if exists sales_lines_month_day_check;
alter table sales_lines add constraint sales_lines_month_day_check check (month = date_trunc('month', day)::date);

alter table sales_lines drop constraint if exists sales_lines_pkey;
alter table sales_lines add primary key (tenant_id, counterparty_id, product_id, day, by_day);
create index if not exists sales_lines_day on sales_lines (tenant_id, day);

-- Дни, закрытые загруженным отчётом 1С (по месяцу — все дни месяца).
create table if not exists sales_report_days (
  tenant_id    uuid not null references tenants(id),
  day          date not null,
  uploaded_by  uuid references profiles(user_id),
  uploaded_at  timestamptz not null default now(),
  primary key (tenant_id, day)
);
alter table sales_report_days enable row level security;

-- Месяцы, уже загруженные помесячными отчётами, закрыты отчётом целиком.
insert into sales_report_days (tenant_id, day, uploaded_at)
select distinct l.tenant_id, d::date, now()
from (select distinct tenant_id, month from sales_lines) l
cross join lateral generate_series(l.month, (l.month + interval '1 month' - interval '1 day')::date, interval '1 day') d
on conflict do nothing;
