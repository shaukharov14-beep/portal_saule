-- Заказ по интеллект-карте «Портал КФС»: упаковка и итоги в кг/м³, подбор заказа (по бюджету и по остаткам),
-- дата готовности, файлы к заказу, «зелёное сальдо» на отгрузку, приёмка и претензии, анкета бизнеса клиента.
-- Хозяин всех этих данных — портал. Выполнять после 0005_crm.sql.

-- ───────── Упаковка товара (1С её не передаёт: заполняет менеджер на портале) ─────────
alter table products add column boxes_per_pallet integer check (boxes_per_pallet > 0);   -- коробок на паллете
alter table products add column box_volume_m3   numeric(10,5) check (box_volume_m3 > 0); -- объём коробки, м³

-- ───────── Заказ ─────────
alter table orders add column ready_date date;                       -- дата готовности, указывает менеджер при подтверждении
alter table orders add column delivery_method text not null default 'delivery'
  check (delivery_method in ('delivery', 'pickup'));                  -- pickup = самовывоз: нужна доверенность на водителя
alter table orders add column basis text not null default 'manual'
  check (basis in ('manual', 'budget', 'stock'));                     -- как собран: вручную, подбор по бюджету, по остаткам
-- Исключение для предоплаты: клиент приложил платёжное поручение — отгрузку согласуют менеджер и бухгалтер.
alter table orders add column po_manager_by    uuid references profiles(user_id);
alter table orders add column po_manager_at    timestamptz;
alter table orders add column po_accountant_by uuid references profiles(user_id);
alter table orders add column po_accountant_at timestamptz;
-- Приёмка: заказ завершён, когда клиент получил товар и не имеет претензий.
alter table orders add column receipt_status  text check (receipt_status in ('received', 'claim', 'resolved'));
alter table orders add column receipt_at      timestamptz;
alter table orders add column receipt_by      uuid references profiles(user_id);
alter table orders add column receipt_comment text;

-- Файлы к заказу: доверенность, платёжное поручение, акт претензии, прочее.
create table order_files (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references tenants(id),
  order_id     uuid not null references orders(id),
  file_id      uuid not null references files(id),
  category     text not null check (category in ('poa', 'payment_order', 'claim', 'other')),
  note         text,
  uploaded_by  uuid references profiles(user_id),
  created_at   timestamptz not null default now(),
  deleted_at   timestamptz,
  deleted_by   uuid references profiles(user_id)
);
create index order_files_order on order_files (order_id, created_at) where deleted_at is null;
create index order_files_file on order_files (file_id);

-- ───────── Остатки у клиента (ввод при заказе «по остаткам») ─────────
create table stock_reports (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references tenants(id),
  counterparty_id  uuid not null references counterparties(id),
  contract_id      uuid not null references contracts(id),
  report_date      date not null,
  cover_days       integer not null,          -- на сколько дней продаж рассчитан запас
  created_by       uuid references profiles(user_id),
  created_at       timestamptz not null default now()
);
create index stock_reports_cp on stock_reports (counterparty_id, report_date desc);

create table stock_report_lines (
  report_id   uuid not null references stock_reports(id) on delete cascade,
  product_id  uuid not null references products(id),
  stock_qty   numeric(15,3) not null check (stock_qty >= 0),
  daily_qty   numeric(15,3) not null default 0,   -- средние продажи в день (по закупкам за 90 дней)
  suggested   numeric(15,3) not null default 0,   -- предложенный заказ
  primary key (report_id, product_id)
);

-- Настройки заказа арендатора.
create table order_settings (
  tenant_id        uuid primary key references tenants(id),
  stock_cover_days integer not null default 28 check (stock_cover_days between 7 and 120), -- целевой запас у клиента
  updated_at       timestamptz not null default now(),
  updated_by       uuid references profiles(user_id)
);

-- ───────── Анкета бизнеса клиента ─────────
alter table counterparty_profiles add column business jsonb not null default '{}'::jsonb;

alter table order_files enable row level security;
alter table stock_reports enable row level security;
alter table stock_report_lines enable row level security;
alter table order_settings enable row level security;
