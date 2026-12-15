-- Удаляет все демо-данные (guid_1c 'demo-…', пользователи @demo.test) со всеми связанными записями.
-- Выполнить в Supabase → SQL Editor. Реальные данные, прайс-лист, каналы и ваши пользователи не затрагиваются.
-- Таблицы из ещё не выполненных миграций пропускаются.
set search_path = public;

create or replace function pg_temp.run(t text, q text, a uuid[]) returns void language plpgsql as $f$
begin
  if to_regclass('public.' || t) is not null then execute q using a; end if;
end $f$;

do $$
declare cps uuid[]; usr uuid[]; prods uuid[]; pts uuid[]; r record;
begin
  select coalesce(array_agg(id), '{}') into cps from counterparties where guid_1c like 'demo-%';
  select coalesce(array_agg(user_id), '{}') into usr from profiles where email like '%@demo.test' or counterparty_id = any(cps);
  select coalesce(array_agg(id), '{}') into prods from products where guid_1c like 'demo-%';
  select coalesce(array_agg(id), '{}') into pts from price_types where guid_1c like 'demo-%';

  -- Заказы и документы демо-контрагентов.
  perform pg_temp.run('documents', 'delete from documents where counterparty_id = any($1) or order_id in (select id from orders where counterparty_id = any($1))', cps);
  perform pg_temp.run('order_files', 'delete from order_files where order_id in (select id from orders where counterparty_id = any($1))', cps);
  perform pg_temp.run('marketing_expenses', 'delete from marketing_expenses where counterparty_id = any($1) or agreement_id in (select id from agreements where counterparty_id = any($1))', cps);
  perform pg_temp.run('orders', 'delete from orders where counterparty_id = any($1)', cps);
  perform pg_temp.run('agreements', 'delete from agreements where counterparty_id = any($1)', cps);
  perform pg_temp.run('payments', 'delete from payments where counterparty_id = any($1)', cps);
  perform pg_temp.run('balances', 'delete from balances where contract_id in (select id from contracts where counterparty_id = any($1))', cps);
  perform pg_temp.run('cart_items', 'delete from cart_items where contract_id in (select id from contracts where counterparty_id = any($1))', cps);
  perform pg_temp.run('spec_counters', 'delete from spec_counters where contract_id in (select id from contracts where counterparty_id = any($1))', cps);
  perform pg_temp.run('agreement_contracts', 'delete from agreement_contracts where contract_id in (select id from contracts where counterparty_id = any($1))', cps);
  perform pg_temp.run('stock_reports', 'delete from stock_reports where counterparty_id = any($1)', cps);
  perform pg_temp.run('sellout_uploads', 'delete from sellout_uploads where counterparty_id = any($1)', cps);

  -- Остальные таблицы, где есть демо-контрагент (аналитика, CRM, анкеты, файлы, договоры, журналы).
  for r in
    select cl.relname as tbl, a.attname as col
    from pg_constraint c
    join pg_class cl on cl.oid = c.conrelid
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and c.confrelid = 'public.counterparties'::regclass
      and cl.relname not in ('contracts', 'profiles')
  loop
    execute format('delete from public.%I where %I = any($1)', r.tbl, r.col) using cps;
  end loop;
  delete from contracts where counterparty_id = any(cps);

  -- Ссылки на демо-пользователей в записях, которые остаются, — обнулить; их сессии и коды входа — удалить.
  for r in
    select cl.relname as tbl, a.attname as col, a.attnotnull as nn
    from pg_constraint c
    join pg_class cl on cl.oid = c.conrelid
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and c.confrelid = 'public.profiles'::regclass
  loop
    if r.nn then execute format('delete from public.%I where %I = any($1)', r.tbl, r.col) using usr;
    else execute format('update public.%I set %I = null where %I = any($1)', r.tbl, r.col, r.col) using usr;
    end if;
  end loop;
  delete from profiles where user_id = any(usr);
  delete from counterparties where id = any(cps);

  -- Демо-товары и демо-типы цен.
  perform pg_temp.run('price_items', 'update price_items set product_id = null where product_id = any($1)', prods);
  perform pg_temp.run('sellout_lines', 'update sellout_lines set product_id = null where product_id = any($1)', prods);
  for r in
    select cl.relname as tbl, a.attname as col
    from pg_constraint c
    join pg_class cl on cl.oid = c.conrelid
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and c.confrelid = 'public.products'::regclass
      and cl.relname not in ('price_items', 'sellout_lines')
  loop
    execute format('delete from public.%I where %I = any($1)', r.tbl, r.col) using prods;
  end loop;
  delete from products where id = any(prods);
  delete from prices where price_type_id = any(pts);
  update contracts set price_type_id = null where price_type_id = any(pts);
  perform pg_temp.run('price_channels', 'update price_channels set price_type_id = null where price_type_id = any($1)', pts);
  delete from price_types where id = any(pts);
end $$;

select (select count(*) from counterparties where guid_1c like 'demo-%') as "демо-контрагентов осталось",
       (select count(*) from products where guid_1c like 'demo-%')       as "демо-товаров осталось",
       (select count(*) from profiles where email like '%@demo.test')    as "демо-пользователей осталось";
