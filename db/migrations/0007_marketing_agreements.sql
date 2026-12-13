-- Маркетинговые соглашения обеих сторон (этап 5, интеллект-карта «Портал КФС»).
-- Виды: скидка %, спеццена на SKU (с обязательством объёма закупки), компенсация рекламы, мотивация сотрудников клиента,
-- накопительная система для точек, акционные цены в накладной, семплинг. Бюджетные виды ограничены бюджетом в тенге,
-- после согласования попадают в маркетинговые затраты (план), по принятым отчётам — в факт.
-- Хозяин — портал. Выполнять после 0006_orders_flow.sql.

alter table agreements drop constraint if exists agreements_kind_check;
alter table agreements add constraint agreements_kind_check check (kind in
  ('discount', 'special_price', 'ad_compensation', 'staff_motivation', 'loyalty', 'promo_price', 'sampling'));
alter table agreements alter column value_pct drop not null;
alter table agreements add constraint agreements_discount_pct check (kind <> 'discount' or value_pct is not null);

alter table agreements add column title          text;
alter table agreements add column description    text;
alter table agreements add column budget_kzt     numeric(15,2) check (budget_kzt > 0);       -- бюджет (бюджетные виды)
alter table agreements add column commit_qty     numeric(15,3) check (commit_qty > 0);       -- обязательство клиента по закупке
alter table agreements add column commit_unit    text check (commit_unit in ('kg', 'unit', 'amount'));
alter table agreements add column units_per_outlet integer check (units_per_outlet > 0);     -- семплинг
alter table agreements add column outlets        integer check (outlets > 0);
alter table agreements add column created_by     uuid references profiles(user_id);
alter table agreements add column updated_at     timestamptz not null default now();

-- Спеццена (special_price) — цена для клиента; акционная цена (promo_price) — цена клиента для точек.
alter table agreement_items add column price numeric(15,2) check (price > 0);

create sequence if not exists agreement_number_seq;

-- Отчёты клиента об исполнении бюджетных соглашений (фото, акты, чеки) и сумма к компенсации.
create table agreement_reports (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenants(id),
  agreement_id  uuid not null references agreements(id) on delete cascade,
  amount_kzt    numeric(15,2) not null check (amount_kzt > 0),
  comment       text,
  status        text not null default 'submitted' check (status in ('submitted', 'accepted', 'rejected')),
  decision      text,
  created_by    uuid references profiles(user_id),
  created_at    timestamptz not null default now(),
  decided_by    uuid references profiles(user_id),
  decided_at    timestamptz
);
create index agreement_reports_ag on agreement_reports (agreement_id, created_at);

create table agreement_report_files (
  report_id  uuid not null references agreement_reports(id) on delete cascade,
  file_id    uuid not null references files(id),
  primary key (report_id, file_id)
);

-- Затраты по соглашению: одна строка на соглашение (план = бюджет, факт = принятые отчёты).
alter table marketing_expenses add column agreement_id uuid references agreements(id);
create unique index marketing_expenses_agreement on marketing_expenses (agreement_id) where agreement_id is not null and deleted_at is null;
alter table marketing_expenses drop constraint if exists marketing_expenses_kind_check;
alter table marketing_expenses add constraint marketing_expenses_kind_check check (kind in
  ('bonus', 'listing', 'promo', 'tasting', 'event', 'pos', 'other',
   'advertising', 'motivation', 'loyalty', 'promo_price', 'sampling'));

alter table agreement_reports enable row level security;
alter table agreement_report_files enable row level security;
