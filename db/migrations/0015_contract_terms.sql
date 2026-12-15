-- Условия работы в договоре портала и тип цен по условиям.
-- Тип договора: дистрибьюторский / поставки / СТМ и контрактное производство (наши образцы) и договор поставки по шаблону контрагента
-- (сети: на портале вносятся условия, юридическая сила — у договора, подписанного вне портала; номер и дата — как в нём).
-- Условия (оплата, доставка, товарно-кредитный лимит, бонусы сети) — структурой в terms; по ним портал подбирает канал цены
-- (условия канала — price_channels.terms). Не подобрался один канал — тип цен назначает менеджер вручную.
-- Каталог клиента открывается, когда договор подписан обеими сторонами и назначен канал: портал публикует цены канала
-- в тип цен «Портал: К…» и заводит договор с условиями (contracts, guid_1c = 'portal:draft:<id договора>').
-- Выполнять после 0014_change_log.sql. Можно выполнять повторно.
set search_path = public;

alter table contract_drafts add column if not exists kind text not null default 'supply';
alter table contract_drafts drop constraint if exists contract_drafts_kind_check;
alter table contract_drafts add constraint contract_drafts_kind_check check (kind in ('distributor', 'supply', 'stm', 'external'));
alter table contract_drafts add column if not exists contract_date date;
alter table contract_drafts add column if not exists terms jsonb not null default '{}';
alter table contract_drafts add column if not exists channel_id uuid references price_channels(id);
alter table contract_drafts add column if not exists price_set text check (price_set in ('auto', 'manual'));
alter table contract_drafts add column if not exists price_set_by uuid references profiles(user_id);
alter table contract_drafts add column if not exists price_set_at timestamptz;
update contract_drafts set contract_date = (created_at at time zone 'Asia/Almaty')::date where contract_date is null;

-- Образец текста — свой для каждого типа договора (договор по шаблону контрагента текста на портале не имеет).
alter table contract_templates add column if not exists kind text not null default 'supply';

-- Условия канала: при каких условиях договора канал подбирается сам. Пустой список — любое значение; {} — только вручную.
--   kinds    — типы договора; payment — prepay / deferral / consignment; delivery — pickup / factory; bonuses — нужны ли бонусы сети.
alter table price_channels add column if not exists terms jsonb not null default '{}';

update price_channels c set terms = v.terms::jsonb
from (values
  ('К1', '{"kinds":["distributor"],"payment":["prepay"],"delivery":["pickup"]}'),
  ('К2', '{"kinds":["distributor"],"payment":["prepay"],"delivery":["factory"]}'),
  ('К3', '{"kinds":["distributor"],"payment":["deferral"],"delivery":["factory"]}'),
  ('К5', '{"kinds":["supply","external"],"payment":["deferral"],"delivery":["factory"],"bonuses":true}'),
  ('К6', '{"kinds":["supply","external"],"payment":["consignment"]}'),
  ('К7', '{"kinds":["stm"]}')
) as v(code, terms)
where c.code = v.code and c.terms = '{}';
