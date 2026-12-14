-- Блок «Товары»: ассортимент, базовые цены завода (БЦЗ) и цены по каналам сбыта.
-- Хозяин — портал (видят и меняют только сотрудники фабрики). Цены 1С (таблица prices) не трогаются:
-- канал можно связать с типом цен 1С, тогда портал показывает расхождение расчёта с 1С.
-- Выполнять после 0009_distributor_scoring.sql.

-- Можно выполнять повторно: существующие таблицы и каналы не трогаются.
-- В Supabase SQL Editor таблицы иногда не находятся без схемы — задаём её явно.
set search_path = public;

-- Позиция ассортимента в прайс-листе. С товаром 1С связывается по названию (product_id может быть пустым,
-- пока товара нет в справочнике 1С или название отличается).
create table if not exists price_items (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenants(id),
  name        text not null,
  name_norm   text not null,             -- для сопоставления: регистр, кавычки, пробелы
  unit        text not null default 'шт',
  product_id  uuid references products(id),
  sort        integer not null default 0,
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (tenant_id, name_norm)
);

-- Базовая цена завода (₸ без скидок, за единицу) с датой начала действия: история сохраняется.
create table if not exists base_prices (
  item_id     uuid not null references price_items(id) on delete cascade,
  valid_from  date not null,
  price       numeric(15,2) not null check (price >= 0),
  set_by      uuid references profiles(user_id),
  set_at      timestamptz not null default now(),
  primary key (item_id, valid_from)
);

-- Канал сбыта. Цена канала = БЦЗ × (1 + Σ надбавок) ÷ (1 − Σ закладываемых %).
-- items: [{"name": "Доставка", "pct": 4, "kind": "markup"},                       — надбавка к БЦЗ, +%
--         {"name": "Коммерческие условия сети", "pct": 15, "kind": "share", "invoice": true}]
--         — закладывается в цену: % от цены канала; invoice = скидка прямо в накладной.
-- Цена в накладной = цена канала × (1 − Σ закладываемых % с invoice).
create table if not exists price_channels (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references tenants(id),
  code           text not null,
  name           text not null,
  items          jsonb not null default '[]',
  round_to       numeric(8,2) not null default 0.01 check (round_to > 0),
  price_type_id  uuid references price_types(id),   -- тип цен 1С, с которым сверяем расчёт
  sort           integer not null default 0,
  active         boolean not null default true,
  updated_at     timestamptz not null default now(),
  updated_by     uuid references profiles(user_id),
  unique (tenant_id, code)
);

-- Журнал изменений цен и каналов: основа для уведомлений партнёров.
create table if not exists pricing_log (
  id          bigserial primary key,
  tenant_id   uuid not null references tenants(id),
  kind        text not null check (kind in ('base_price', 'import', 'channel', 'item')),
  item_id     uuid references price_items(id) on delete set null,
  channel_id  uuid references price_channels(id) on delete set null,
  summary     text not null,
  valid_from  date,
  actor       uuid references profiles(user_id),
  created_at  timestamptz not null default now()
);
create index if not exists pricing_log_recent on pricing_log (tenant_id, created_at desc);

alter table price_items enable row level security;
alter table base_prices enable row level security;
alter table price_channels enable row level security;
alter table pricing_log enable row level security;

-- Каналы из «Конструктора ценовой политики КФ Сауле» (файл Price_List_KF_Saule_71_SKU_KPI.xlsx).
-- Скидки дистрибьюторов (5% в накладной + до 10% кредит-нотой за KPI) закладываются в цену, надбавки — сверху БЦЗ.
insert into price_channels (tenant_id, code, name, items, sort)
select t.id, c.code, c.name, c.items::jsonb, c.sort
from tenants t
cross join (values
  ('К1', 'Дистрибьютор: 100% предоплата, самовывоз — эталон', 1,
   '[{"name":"Базовая скидка в накладной","pct":5,"kind":"share","invoice":true},
     {"name":"KPI 1: выполнение плана sell-out (кредит-нота)","pct":5,"kind":"share"},
     {"name":"KPI 2: прирост АКБ +5% (кредит-нота)","pct":3,"kind":"share"},
     {"name":"KPI 3: своевременная отчётность (кредит-нота)","pct":2,"kind":"share"}]'),
  ('К2', 'Дистрибьютор: 100% предоплата + доставка завода до склада', 2,
   '[{"name":"Доставка","pct":4,"kind":"markup"},
     {"name":"Базовая скидка в накладной","pct":5,"kind":"share","invoice":true},
     {"name":"KPI 1: выполнение плана sell-out (кредит-нота)","pct":5,"kind":"share"},
     {"name":"KPI 2: прирост АКБ +5% (кредит-нота)","pct":3,"kind":"share"},
     {"name":"KPI 3: своевременная отчётность (кредит-нота)","pct":2,"kind":"share"}]'),
  ('К3', 'Дистрибьютор: отсрочка 30 дней + доставка', 3,
   '[{"name":"Доставка","pct":4,"kind":"markup"},
     {"name":"Отсрочка / риск","pct":3.5,"kind":"markup"},
     {"name":"Базовая скидка в накладной","pct":5,"kind":"share","invoice":true},
     {"name":"KPI 1: выполнение плана sell-out (кредит-нота)","pct":5,"kind":"share"},
     {"name":"KPI 2: прирост АКБ +5% (кредит-нота)","pct":3,"kind":"share"},
     {"name":"KPI 3: своевременная оплата (кредит-нота)","pct":2,"kind":"share"}]'),
  ('К4', 'Дистрибьютор: отсрочка 30 дней + доставка + маркетинг завода', 4,
   '[{"name":"Доставка","pct":4,"kind":"markup"},
     {"name":"Отсрочка / риск","pct":3.5,"kind":"markup"},
     {"name":"Маркетинг завода","pct":5,"kind":"markup"},
     {"name":"Ретро-бонус канала","pct":3,"kind":"markup"},
     {"name":"Базовая скидка в накладной","pct":5,"kind":"share","invoice":true},
     {"name":"KPI 1: выполнение плана sell-out (кредит-нота)","pct":5,"kind":"share"},
     {"name":"KPI 2: прирост АКБ +5% (кредит-нота)","pct":3,"kind":"share"},
     {"name":"KPI 3: своевременная оплата (кредит-нота)","pct":2,"kind":"share"}]'),
  ('К5', 'Крупные сети: Magnum, Small, Анвар, Дина (отсрочка 30 дн + РЦ + ретро + промо)', 5,
   '[{"name":"Доставка до РЦ","pct":5,"kind":"markup"},
     {"name":"Отсрочка / риск","pct":4,"kind":"markup"},
     {"name":"Маркетинг завода","pct":6,"kind":"markup"},
     {"name":"Ретро-бонус сети","pct":7,"kind":"markup"},
     {"name":"Скидка в накладной","pct":15,"kind":"share","invoice":true}]'),
  ('К6', 'Сеть супермаркетов: реализация, оплата каждые 14 дней + промо', 6,
   '[{"name":"Доставка","pct":5,"kind":"markup"},
     {"name":"Отсрочка / риск","pct":6,"kind":"markup"},
     {"name":"Маркетинг завода","pct":5,"kind":"markup"},
     {"name":"Ретро-бонус сети","pct":4,"kind":"markup"},
     {"name":"Скидка в накладной","pct":10,"kind":"share","invoice":true}]'),
  ('К7', 'Сеть супермаркетов — СТМ (отсрочка 30 дней, без маркетинга и бренда)', 7,
   '[{"name":"Доставка","pct":4,"kind":"markup"},
     {"name":"Отсрочка / риск","pct":3.5,"kind":"markup"}]')
) as c(code, name, sort, items)
on conflict (tenant_id, code) do nothing;
