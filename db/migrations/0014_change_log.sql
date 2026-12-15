-- Журнал изменений (/manager/history): что поменялось в фундаментальных документах и кто это сделал.
-- Соглашения, договоры портала, цены и себестоимость уже хранят свою историю — журнал читает её.
-- Здесь — то, у чего истории не было: условия договоров (из 1С и портала), реквизиты фабрики,
-- шаблон договора, правила плана. Пишут триггеры, поэтому не теряется ни один путь (обмен 1С, ручной ввод).
-- Выполнять после 0013_shipping_docs.sql.

create table if not exists public.change_log (
  id               bigserial primary key,
  tenant_id        uuid not null references public.tenants(id),
  at               timestamptz not null default now(),
  kind             text not null check (kind in ('contract', 'factory', 'template', 'settings')),
  object_id        uuid,
  counterparty_id  uuid references public.counterparties(id),
  title            text not null,
  changes          jsonb not null default '[]'::jsonb,   -- [{f: поле, o: было, n: стало}]
  source           text not null default 'portal' check (source in ('portal', '1c')),
  actor            uuid references public.profiles(user_id)
);
create index if not exists change_log_tenant_at on public.change_log (tenant_id, at desc);
alter table public.change_log enable row level security;

-- Кто поменял договор на портале (договоры из 1С меняет 1С — там пусто).
alter table public.contracts add column if not exists updated_by uuid references public.profiles(user_id);

create or replace function public.change_log_diff(o jsonb, n jsonb, fields text[]) returns jsonb
language sql immutable as $$
  select coalesce(jsonb_agg(jsonb_build_object('f', f, 'o', o ->> f, 'n', n ->> f)), '[]'::jsonb)
  from unnest(fields) f
  where (o ->> f) is distinct from (n ->> f)
$$;

-- Договоры: номер, валюта, тип цен, отсрочка, лимит, действует, инкотермс, пункт поставки.
create or replace function public.change_log_contracts() returns trigger language plpgsql as $$
declare
  fields text[] := array['number', 'contract_date', 'currency', 'price_type', 'payment_delay_days', 'credit_limit', 'active', 'incoterms', 'delivery_point'];
  o jsonb; n jsonb; d jsonb; src text;
begin
  src := case when new.guid_1c like 'manual:%' or new.guid_1c like 'portal:%' then 'portal' else '1c' end;
  n := to_jsonb(new) || jsonb_build_object('price_type', (select name from public.price_types where id = new.price_type_id));
  if tg_op = 'INSERT' then
    d := public.change_log_diff('{}'::jsonb, n, fields);
    insert into public.change_log (tenant_id, kind, object_id, counterparty_id, title, changes, source, actor)
    values (new.tenant_id, 'contract', new.id, new.counterparty_id, 'Новый договор № ' || new.number, d, src,
            case when src = 'portal' then new.updated_by end);
    return new;
  end if;
  o := to_jsonb(old) || jsonb_build_object('price_type', (select name from public.price_types where id = old.price_type_id));
  d := public.change_log_diff(o, n, fields);
  if jsonb_array_length(d) > 0 then
    insert into public.change_log (tenant_id, kind, object_id, counterparty_id, title, changes, source, actor)
    values (new.tenant_id, 'contract', new.id, new.counterparty_id,
            case when old.active and not new.active then 'Договор № ' || new.number || ' закрыт'
                 else 'Условия договора № ' || new.number end,
            d, src, case when src = 'portal' then new.updated_by end);
  end if;
  return new;
end $$;
drop trigger if exists change_log_contracts on public.contracts;
create trigger change_log_contracts after insert or update on public.contracts
  for each row execute function public.change_log_contracts();

-- Реквизиты фабрики, подпись и печать, реквизиты для отгрузочных документов.
create or replace function public.change_log_factory() returns trigger language plpgsql as $$
declare
  o jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else '{}'::jsonb end;
  n jsonb := to_jsonb(new);
  d jsonb;
begin
  d := public.change_log_diff(o, n, array['legal_name', 'city_name', 'requisites', 'director_name', 'director_position', 'director_basis']);
  if (o -> 'sign_file_id') is distinct from (n -> 'sign_file_id') then
    d := d || jsonb_build_array(jsonb_build_object('f', 'sign', 'o', case when o ->> 'sign_file_id' is null then null else 'есть' end, 'n', case when n ->> 'sign_file_id' is null then 'удалена' else 'новая' end));
  end if;
  if (o -> 'stamp_file_id') is distinct from (n -> 'stamp_file_id') then
    d := d || jsonb_build_array(jsonb_build_object('f', 'stamp', 'o', case when o ->> 'stamp_file_id' is null then null else 'есть' end, 'n', case when n ->> 'stamp_file_id' is null then 'удалена' else 'новая' end));
  end if;
  if coalesce(o -> 'docs', '{}'::jsonb) is distinct from coalesce(n -> 'docs', '{}'::jsonb) then
    d := d || coalesce((
      select jsonb_agg(jsonb_build_object('f', 'docs.' || k, 'o', o -> 'docs' ->> k, 'n', n -> 'docs' ->> k))
      from (select jsonb_object_keys(coalesce(o -> 'docs', '{}'::jsonb)) k union select jsonb_object_keys(coalesce(n -> 'docs', '{}'::jsonb))) keys
      where (o -> 'docs' ->> k) is distinct from (n -> 'docs' ->> k)), '[]'::jsonb);
  end if;
  if jsonb_array_length(d) > 0 then
    insert into public.change_log (tenant_id, kind, title, changes, actor)
    values (new.tenant_id, 'factory', 'Реквизиты фабрики', d, new.updated_by);
  end if;
  return new;
end $$;
drop trigger if exists change_log_factory on public.factory_profile;
create trigger change_log_factory after insert or update on public.factory_profile
  for each row execute function public.change_log_factory();

-- Шаблон договора: каждое сохранение — новая строка шаблона.
create or replace function public.change_log_template() returns trigger language plpgsql as $$
declare
  prev text;
begin
  select body into prev from public.contract_templates
   where tenant_id = new.tenant_id and id <> new.id order by updated_at desc limit 1;
  if prev is distinct from new.body then
    insert into public.change_log (tenant_id, kind, object_id, title, changes, actor)
    values (new.tenant_id, 'template', new.id, 'Шаблон договора «' || new.title || '»',
            jsonb_build_array(jsonb_build_object('f', 'body', 'o', case when prev is null then null else length(prev) || ' зн.' end, 'n', length(new.body) || ' зн.')),
            new.updated_by);
  end if;
  return new;
end $$;
drop trigger if exists change_log_template on public.contract_templates;
create trigger change_log_template after insert on public.contract_templates
  for each row execute function public.change_log_template();

-- Правила расчёта плана.
create or replace function public.change_log_settings() returns trigger language plpgsql as $$
declare
  d jsonb := public.change_log_diff(case when tg_op = 'UPDATE' then to_jsonb(old) else '{}'::jsonb end, to_jsonb(new),
                                    array['plan_growth_pct', 'amounts_include_vat']);
begin
  if jsonb_array_length(d) > 0 then
    insert into public.change_log (tenant_id, kind, title, changes, actor)
    values (new.tenant_id, 'settings', 'Правила плана и аналитики', d, new.updated_by);
  end if;
  return new;
end $$;
drop trigger if exists change_log_settings on public.analytics_settings;
create trigger change_log_settings after insert or update on public.analytics_settings
  for each row execute function public.change_log_settings();
