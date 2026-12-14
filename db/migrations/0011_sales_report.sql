-- 0011: история продаж по ассортименту из «Отчёта о реализации» 1С.
-- Строка = контрагент × товар × месяц. Контрагенты и товары, которых ещё нет в справочниках, создаются
-- из отчёта с guid_1c = 'report:<нормализованное наименование>'; когда 1С пришлёт их по обмену,
-- портал свяжет запись по наименованию и заменит guid настоящим. Выполнять после 0010.

-- В SQL Editor Supabase таблицы без схемы иногда не находятся (см. 0009) — схема задана явно.
set search_path to public;

-- Группа покупателей из 1С («Дистрибьюторы», «Экспорт», «Фирменный магазин/Розница», …) — канал продаж.
alter table counterparties add column if not exists channel text;
-- Не учитывать в анализе продаж (например, компании группы, кроме выбранных). Строки такого контрагента
-- при загрузке отчёта пропускаются.
alter table counterparties add column if not exists sales_excluded boolean not null default false;

-- Другие наименования того же контрагента (смена формы ТОО → ИП и т. п.): при загрузке отчёта
-- строки с этим наименованием идут на указанного контрагента.
create table if not exists counterparty_aliases (
  tenant_id        uuid not null references tenants(id),
  name_norm        text not null,
  counterparty_id  uuid not null references counterparties(id),
  name             text not null,
  created_by       uuid references profiles(user_id),
  created_at       timestamptz not null default now(),
  primary key (tenant_id, name_norm)
);

create table if not exists sales_lines (
  tenant_id        uuid not null references tenants(id),
  counterparty_id  uuid not null references counterparties(id),
  product_id       uuid not null references products(id),
  month            date not null check (extract(day from month) = 1),
  qty              numeric(15,3) not null,           -- в единице номенклатуры, с учётом возвратов
  weight_kg        numeric(15,3) not null,           -- qty × вес единицы (из наименования, иначе коэффициент 1С)
  amount           numeric(15,2) not null,           -- ₸ с НДС, с учётом возвратов, как в отчёте 1С
  amount_net       numeric(15,2) not null,           -- ₸ без НДС: экспорт — 0%, 2025 — 12%, с 2026 — 16%
  uploaded_by      uuid references profiles(user_id),
  uploaded_at      timestamptz not null default now(),
  primary key (tenant_id, counterparty_id, product_id, month)
);
create index if not exists sales_lines_month on sales_lines (tenant_id, month);
create index if not exists sales_lines_product on sales_lines (tenant_id, product_id, month);

-- Итог по контрагенту за месяц: выручка с НДС (для дашборда). amount_kzt остаётся без НДС.
alter table sales_history add column if not exists amount_vat numeric(15,2);

-- Регион из анкеты контрагента — разрез отчётов по ассортименту.
alter table counterparty_profiles add column if not exists region text;

alter table counterparty_aliases enable row level security;
alter table sales_lines enable row level security;
