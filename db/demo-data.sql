-- Демо-данные для тестового стенда. Выполнить в Supabase → SQL Editor целиком (после миграций 0001–0005).
-- Все объекты помечены guid_1c = 'demo-…' или email @demo.test. Удалить: db/demo-remove.sql.
-- В рабочей базе не выполнять.
--
-- Входы (код покажется на экране при AUTH_SHOW_CODE=1):
--   buyer.almaty@demo.test      — ТОО «Демо Дистрибуция Алматы», KZT: заказы во всех статусах, скидки
--   buyer.shymkent@demo.test    — ТОО «Демо Трейд Шымкент», KZT: долг у самого лимита → заказ на согласование
--   owner.tashkent@demo.test    — OOO «Demo Savdo Toshkent», USD: просрочка, ошибка обмена по заказу
--   manager@demo.test           — менеджер фабрики (роль admin — все возможности, отдельно: db/demo-manager.sql)

-- ───────── Вспомогательные функции (живут только в этом сеансе) ─────────

-- Момент времени по Алматы: дата + время.
create or replace function pg_temp.at(p_date date, p_time text)
returns timestamptz language sql as $$
  select least((p_date + p_time::time) at time zone 'Asia/Almaty', now());
$$;

-- Заказ по договору: цены — из типа цен договора на дату заказа, скидка — максимальная по согласованным соглашениям.
create or replace function pg_temp.demo_order(p_ct text, p_status text, p_date date, p_skus text[], p_qtys numeric[],
                                              p_by text, p_comment text default null)
returns uuid language plpgsql as $$
declare v_ct record; v_id uuid; v_by uuid;
begin
  select * into v_ct from contracts where guid_1c = p_ct;
  select user_id into v_by from profiles where email = p_by;
  insert into orders (tenant_id, counterparty_id, contract_id, currency, order_date, status, created_by, comment, created_at, updated_at)
  values (v_ct.tenant_id, v_ct.counterparty_id, v_ct.id, v_ct.currency, p_date, p_status, v_by, p_comment,
          pg_temp.at(p_date, '09:00'), pg_temp.at(p_date, '09:00'))
  returning id into v_id;
  for i in 1 .. array_length(p_skus, 1) loop
    insert into order_lines (order_id, line_no, product_id, qty, base_price, discount_pct, price, amount, agreement_id)
    select v_id, i, p.id, p_qtys[i], pr.price, coalesce(d.pct, 0),
           round(pr.price * (1 - coalesce(d.pct, 0) / 100), 2),
           round(round(pr.price * (1 - coalesce(d.pct, 0) / 100), 2) * p_qtys[i], 2),
           d.aid
    from products p
    join lateral (select price from prices where product_id = p.id and price_type_id = v_ct.price_type_id
                  and valid_from <= p_date order by valid_from desc limit 1) pr on true
    left join lateral (
      select a.value_pct as pct, a.id as aid from agreements a
      join agreement_contracts ac on ac.agreement_id = a.id and ac.contract_id = v_ct.id
      left join agreement_items ai on ai.agreement_id = a.id
      where a.status = 'agreed' and p_date between a.valid_from and a.valid_to
        and (a.scope = 'all' or ai.product_id = p.id or ai.group_guid_1c = p.group_guid_1c)
      order by a.value_pct desc limit 1) d on true
    where p.guid_1c = 'demo-' || p_skus[i];
  end loop;
  update orders set total = (select sum(amount) from order_lines where order_id = v_id) where id = v_id;
  return v_id;
end $$;

create or replace function pg_temp.demo_hist(p_order uuid, p_status text, p_actor text, p_at timestamptz, p_comment text default null)
returns void language sql as $$
  insert into order_status_history (order_id, status, actor, comment, created_at) values (p_order, p_status, p_actor, p_comment, p_at);
$$;

-- Подтверждение менеджером.
create or replace function pg_temp.demo_confirm(p_order uuid, p_at timestamptz)
returns void language plpgsql as $$
declare v_mgr uuid;
begin
  select user_id into v_mgr from profiles where email = 'manager@demo.test';
  update orders set status = 'confirmed', confirmed_by = v_mgr, confirmed_at = p_at where id = p_order;
  perform pg_temp.demo_hist(p_order, 'confirmed', 'manager:' || v_mgr, p_at);
end $$;

-- Счёт из 1С: документ и реквизиты счёта в заказе.
create or replace function pg_temp.demo_invoice(p_order uuid, p_no text, p_date date)
returns void language plpgsql as $$
declare o record;
begin
  update orders set status = 'invoiced', invoice_guid_1c = 'demo-inv-' || p_no, invoice_number = p_no,
         invoice_date = p_date, invoice_amount = total
  where id = p_order returning * into o;
  insert into documents (tenant_id, kind, guid_1c, number, doc_date, order_id, counterparty_id, contract_id,
                         invoice_guid_1c, amount, currency, created_at)
  values (o.tenant_id, 'invoice', o.invoice_guid_1c, p_no, p_date, o.id, o.counterparty_id, o.contract_id,
          o.invoice_guid_1c, o.total, o.currency, pg_temp.at(p_date, '15:00'));
  perform pg_temp.demo_hist(p_order, 'invoiced', '1c', pg_temp.at(p_date, '15:00'), 'Счёт № ' || p_no || ' от ' || to_char(p_date, 'DD.MM.YYYY'));
end $$;

-- Отгрузка из 1С: накладная З-2, ТТН и ЭСФ.
create or replace function pg_temp.demo_ship(p_order uuid, p_no text, p_date date, p_esf_status text default 'Принят')
returns void language plpgsql as $$
declare o record;
begin
  update orders set status = 'shipped' where id = p_order returning * into o;
  insert into documents (tenant_id, kind, guid_1c, number, doc_date, order_id, counterparty_id, contract_id,
                         invoice_guid_1c, amount, currency, status, created_at)
  values
    (o.tenant_id, 'shipment', 'demo-shp-' || p_no, p_no, p_date, o.id, o.counterparty_id, o.contract_id,
     o.invoice_guid_1c, o.total, o.currency, null, pg_temp.at(p_date, '16:00')),
    (o.tenant_id, 'ttn', 'demo-ttn-' || p_no, 'ТТН-' || p_no, p_date, o.id, o.counterparty_id, o.contract_id,
     o.invoice_guid_1c, null, null, null, pg_temp.at(p_date, '16:00')),
    (o.tenant_id, 'esf', 'demo-esf-' || p_no, 'KZ-ESF-' || p_no, p_date, o.id, o.counterparty_id, o.contract_id,
     o.invoice_guid_1c, o.total, o.currency, p_esf_status, pg_temp.at(p_date, '17:00'));
  insert into shipment_lines (document_id, product_id, qty, price, amount)
  select d.id, l.product_id, l.qty, l.price, l.amount
  from documents d join order_lines l on l.order_id = o.id
  where d.guid_1c = 'demo-shp-' || p_no;
  perform pg_temp.demo_hist(p_order, 'shipped', '1c', pg_temp.at(p_date, '16:00'), 'Накладная № ' || p_no);
end $$;

-- Оплата из 1С по счёту заказа (доля от суммы счёта).
create or replace function pg_temp.demo_pay(p_order uuid, p_share numeric, p_date date, p_no text)
returns void language plpgsql as $$
declare o record; v_amt numeric; v_paid numeric; v_ps text; v_st text;
begin
  select * into o from orders where id = p_order;
  v_amt := round(o.invoice_amount * p_share, 2);
  insert into payments (tenant_id, guid_1c, pay_date, counterparty_id, contract_id, invoice_guid_1c, amount, currency, purpose)
  values (o.tenant_id, 'demo-pay-' || p_no, p_date, o.counterparty_id, o.contract_id, o.invoice_guid_1c, v_amt, o.currency,
          'Оплата по счёту № ' || o.invoice_number);
  v_paid := o.paid_amount + v_amt;
  v_ps := case when v_paid + 0.005 >= o.invoice_amount then 'paid' else 'partial' end;
  v_st := case when o.status = 'shipped' and v_ps = 'paid' then 'closed' else o.status end;
  update orders set paid_amount = v_paid, payment_status = v_ps, status = v_st where id = p_order;
  perform pg_temp.demo_hist(p_order, v_st, '1c', pg_temp.at(p_date, '12:00'),
    'Оплата: ' || case v_ps when 'paid' then 'оплачен' else 'оплачен частично' end);
end $$;

create or replace function pg_temp.money_text(v numeric, cur text)
returns text language sql as $$
  select translate(to_char(v, 'FM999,999,999,990.00'), ',.', ' ,') || ' ' || case cur when 'KZT' then '₸' when 'USD' then '$' else cur end;
$$;

-- ───────── Данные ─────────

do $$
declare
  t uuid; pt_kzt uuid; pt_usd uuid;
  cp_alm uuid; cp_shy uuid; cp_tas uuid;
  ct_alm uuid; ct_shy uuid; ct_tas uuid;
  ag uuid; o uuid; v_open numeric;
  d date := (now() at time zone 'Asia/Almaty')::date;
  r record;
begin
  select id into t from tenants order by created_at limit 1;
  if t is null then raise exception 'В базе нет арендатора: сначала выполните db/supabase-setup.sql'; end if;
  if exists (select 1 from counterparties where guid_1c like 'demo-%') then
    raise exception 'Демо-данные уже загружены. Чтобы загрузить заново, сначала выполните db/demo-remove.sql';
  end if;

  -- Типы цен, контрагенты, договоры
  insert into price_types (tenant_id, guid_1c, name, currency) values (t, 'demo-pt-kzt', 'Оптовая KZT', 'KZT') returning id into pt_kzt;
  insert into price_types (tenant_id, guid_1c, name, currency) values (t, 'demo-pt-usd', 'Экспорт USD', 'USD') returning id into pt_usd;

  insert into counterparties (tenant_id, guid_1c, name, bin, country)
    values (t, 'demo-cp-alm', 'ТОО «Демо Дистрибуция Алматы»', '000000000001', 'Казахстан') returning id into cp_alm;
  insert into counterparties (tenant_id, guid_1c, name, bin, country)
    values (t, 'demo-cp-shy', 'ТОО «Демо Трейд Шымкент»', '000000000002', 'Казахстан') returning id into cp_shy;
  insert into counterparties (tenant_id, guid_1c, name, country)
    values (t, 'demo-cp-tas', 'OOO «Demo Savdo Toshkent»', 'Узбекистан') returning id into cp_tas;

  insert into contracts (tenant_id, guid_1c, counterparty_id, number, contract_date, currency, price_type_id, payment_delay_days, credit_limit)
    values (t, 'demo-ct-alm', cp_alm, 'Д-ДЕМО-01/2026', '2026-01-10', 'KZT', pt_kzt, 14, 15000000) returning id into ct_alm;
  insert into contracts (tenant_id, guid_1c, counterparty_id, number, contract_date, currency, price_type_id, payment_delay_days, credit_limit)
    values (t, 'demo-ct-shy', cp_shy, 'Д-ДЕМО-02/2026', '2026-02-03', 'KZT', pt_kzt, 7, 5000000) returning id into ct_shy;
  insert into contracts (tenant_id, guid_1c, counterparty_id, number, contract_date, currency, price_type_id, payment_delay_days,
                         credit_limit, incoterms, delivery_point)
    values (t, 'demo-ct-tas', cp_tas, 'EXP-ДЕМО-03/2026', '2026-02-15', 'USD', pt_usd, 30, 50000, 'DAP Ташкент', 'Ташкент')
    returning id into ct_tas;

  -- Номенклатура и цены
  for r in select * from (values
    ('Вафли', 'demo-g-waf', 'Вафли «Демо» сливочные 200 г', 'W-200-SL', 'шт', 24, 520, 0.62),
    ('Вафли', 'demo-g-waf', 'Вафли «Демо» шоколадные 200 г', 'W-200-CH', 'шт', 24, 540, 0.64),
    ('Вафли', 'demo-g-waf', 'Вафли «Демо» лимонные 200 г', 'W-200-LM', 'шт', 24, 520, 0.62),
    ('Вафли', 'demo-g-waf', 'Вафли «Демо» ореховые 450 г', 'W-450-NT', 'шт', 12, 1090, 1.31),
    ('Вафли', 'demo-g-waf', 'Вафли весовые ассорти', 'W-KG-AS', 'кг', 5, 1850, 2.20),
    ('Печенье', 'demo-g-cook', 'Печенье «Демо» сахарное 400 г', 'C-400-SG', 'шт', 16, 610, 0.74),
    ('Печенье', 'demo-g-cook', 'Печенье «Демо» овсяное 400 г', 'C-400-OT', 'шт', 16, 690, 0.82),
    ('Печенье', 'demo-g-cook', 'Печенье «Демо» с какао 300 г', 'C-300-CC', 'шт', 20, 560, 0.66),
    ('Печенье', 'demo-g-cook', 'Крекер «Демо» солёный 250 г', 'C-250-KR', 'шт', 24, 430, 0.52),
    ('Вафельные торты', 'demo-g-cake', 'Вафельный торт «Демо» 350 г', 'T-350-CL', 'шт', 10, 1250, 1.48),
    ('Вафельные торты', 'demo-g-cake', 'Вафельный торт «Демо» в глазури 450 г', 'T-450-GL', 'шт', 8, 1640, 1.95)
  ) as x(gname, gguid, name, sku, unit, pack, kzt, usd) loop
    with p as (
      insert into products (tenant_id, guid_1c, sku, name, group_guid_1c, group_name, unit, pack_qty, vat_rate)
      values (t, 'demo-' || r.sku, r.sku, r.name, r.gguid, r.gname, r.unit, r.pack, 12) returning id
    )
    insert into prices (tenant_id, price_type_id, product_id, price, valid_from)
    select t, pt_kzt, p.id, r.kzt, date '2026-01-01' from p
    union all select t, pt_usd, p.id, r.usd, date '2026-01-01' from p;
  end loop;

  -- Соглашения о скидках (Алматы): 5% на группу «Вафли», 8% на торт в глазури
  insert into agreements (tenant_id, number, counterparty_id, scope, value_pct, valid_from, valid_to, status, initiator,
                          client_accepted_at, factory_accepted_at)
    values (t, 'СК-ДЕМО-001', cp_alm, 'group', 5, date_trunc('month', d) - interval '2 months',
            (date_trunc('month', d) + interval '2 months' - interval '1 day')::date, 'agreed', 'client', now(), now())
    returning id into ag;
  insert into agreement_contracts values (ag, ct_alm);
  insert into agreement_items (agreement_id, group_guid_1c) values (ag, 'demo-g-waf');

  insert into agreements (tenant_id, number, counterparty_id, scope, value_pct, valid_from, valid_to, status, initiator,
                          client_accepted_at, factory_accepted_at)
    values (t, 'СК-ДЕМО-002', cp_alm, 'sku', 8, date_trunc('month', d),
            (date_trunc('month', d) + interval '1 month' - interval '1 day')::date, 'agreed', 'factory', now(), now())
    returning id into ag;
  insert into agreement_contracts values (ag, ct_alm);
  insert into agreement_items (agreement_id, product_id) select ag, id from products where guid_1c = 'demo-T-450-GL';

  -- Пользователи
  insert into profiles (tenant_id, role, counterparty_id, client_role, full_name, email, phone) values
    (t, 'client', cp_alm, 'buyer', 'Айгерим Демо', 'buyer.almaty@demo.test', '+7 700 000 00 01'),
    (t, 'client', cp_alm, 'accountant', 'Гульнара Демо', 'accountant.almaty@demo.test', null),
    (t, 'client', cp_shy, 'buyer', 'Ерлан Демо', 'buyer.shymkent@demo.test', null),
    (t, 'client', cp_tas, 'owner', 'Rustam Demo', 'owner.tashkent@demo.test', null),
    (t, 'admin', null, null, 'Менеджер Демо', 'manager@demo.test', null)
  on conflict (tenant_id, lower(email)) where email is not null
    do update set role = excluded.role, counterparty_id = excluded.counterparty_id, client_role = excluded.client_role, active = true;

  -- Алматы: закрытый заказ (отгружен и оплачен)
  o := pg_temp.demo_order('demo-ct-alm', 'submitted', d - 40, array['W-200-SL','W-200-CH','C-400-SG','T-350-CL'],
                          array[960, 720, 640, 110], 'buyer.almaty@demo.test');
  perform pg_temp.demo_hist(o, 'submitted', 'client:' || (select user_id from profiles where email = 'buyer.almaty@demo.test'), pg_temp.at(d - 40, '10:15'));
  perform pg_temp.demo_confirm(o, pg_temp.at(d - 40, '11:30'));
  perform pg_temp.demo_invoice(o, 'СЧ-000381', d - 40);
  perform pg_temp.demo_ship(o, 'РН-000377', d - 38);
  perform pg_temp.demo_pay(o, 1, d - 30, 'alm-1');

  -- Алматы: отгружен, оплачен наполовину
  o := pg_temp.demo_order('demo-ct-alm', 'submitted', d - 18, array['W-450-NT','W-200-LM','C-400-OT','C-250-KR','T-450-GL'],
                          array[240, 480, 320, 480, 64], 'buyer.almaty@demo.test', 'Разгрузка с 9:00 до 17:00');
  perform pg_temp.demo_hist(o, 'submitted', 'client:' || (select user_id from profiles where email = 'buyer.almaty@demo.test'), pg_temp.at(d - 18, '10:15'));
  perform pg_temp.demo_confirm(o, pg_temp.at(d - 18, '12:05'));
  perform pg_temp.demo_invoice(o, 'СЧ-000412', d - 18);
  perform pg_temp.demo_ship(o, 'РН-000409', d - 16);
  perform pg_temp.demo_pay(o, 0.5, d - 9, 'alm-2');

  -- Алматы: счёт выставлен, ждёт оплаты
  o := pg_temp.demo_order('demo-ct-alm', 'submitted', d - 5, array['W-200-SL','W-KG-AS','C-300-CC','T-350-CL'],
                          array[1200, 40, 400, 80], 'buyer.almaty@demo.test');
  perform pg_temp.demo_hist(o, 'submitted', 'client:' || (select user_id from profiles where email = 'buyer.almaty@demo.test'), pg_temp.at(d - 5, '10:15'));
  perform pg_temp.demo_confirm(o, pg_temp.at(d - 5, '10:50'));
  perform pg_temp.demo_invoice(o, 'СЧ-000437', d - 5);

  -- Алматы: только что отправлен, ждёт подтверждения менеджера
  o := pg_temp.demo_order('demo-ct-alm', 'submitted', d, array['W-200-CH','C-400-SG','T-450-GL'],
                          array[480, 320, 40], 'buyer.almaty@demo.test', 'Отгрузка до пятницы, склад на Рыскулова');
  perform pg_temp.demo_hist(o, 'submitted', 'client:' || (select user_id from profiles where email = 'buyer.almaty@demo.test'), pg_temp.at(d, '09:20'));

  -- Шымкент: закрытый заказ месяц назад
  o := pg_temp.demo_order('demo-ct-shy', 'submitted', d - 28, array['W-200-SL','C-400-SG'], array[480, 320], 'buyer.shymkent@demo.test');
  perform pg_temp.demo_hist(o, 'submitted', 'client:' || (select user_id from profiles where email = 'buyer.shymkent@demo.test'), pg_temp.at(d - 28, '10:15'));
  perform pg_temp.demo_confirm(o, pg_temp.at(d - 28, '11:00'));
  perform pg_temp.demo_invoice(o, 'СЧ-000396', d - 28);
  perform pg_temp.demo_ship(o, 'РН-000392', d - 27);
  perform pg_temp.demo_pay(o, 1, d - 20, 'shy-1');

  -- Шымкент: заказ сверх кредитного лимита → на согласовании
  o := pg_temp.demo_order('demo-ct-shy', 'needs_approval', d - 1, array['W-200-CH','W-450-NT','C-400-OT'],
                          array[480, 120, 160], 'buyer.shymkent@demo.test');
  select total into v_open from orders where id = o;
  update orders set approval_reason = 'Превышен кредитный лимит ' || pg_temp.money_text(5000000, 'KZT')
    || ': долг с открытыми заказами и этим заказом — ' || pg_temp.money_text(4870000 + v_open, 'KZT') where id = o;
  perform pg_temp.demo_hist(o, 'needs_approval', 'client:' || (select user_id from profiles where email = 'buyer.shymkent@demo.test'),
    pg_temp.at(d - 1, '15:40'), (select approval_reason from orders where id = o));

  -- Ташкент: старый заказ отгружен, оплачен частично (отсюда просрочка)
  o := pg_temp.demo_order('demo-ct-tas', 'submitted', d - 50, array['W-200-SL','W-200-CH','W-200-LM','T-350-CL'],
                          array[4800, 4800, 2400, 1200], 'owner.tashkent@demo.test');
  perform pg_temp.demo_hist(o, 'submitted', 'client:' || (select user_id from profiles where email = 'owner.tashkent@demo.test'), pg_temp.at(d - 50, '10:15'));
  perform pg_temp.demo_confirm(o, pg_temp.at(d - 50, '13:00'));
  perform pg_temp.demo_invoice(o, 'СЧ-000366', d - 50);
  perform pg_temp.demo_ship(o, 'РН-000360', d - 47);
  perform pg_temp.demo_pay(o, 0.6, d - 25, 'tas-1');

  -- Ташкент: подтверждён, но 1С не смогла создать счёт → менеджер видит ошибку и кнопку «Повторить»
  o := pg_temp.demo_order('demo-ct-tas', 'submitted', d - 2, array['W-450-NT','C-400-OT','T-450-GL'],
                          array[1200, 1600, 400], 'owner.tashkent@demo.test', 'Сертификаты происхождения — СТ-1');
  perform pg_temp.demo_hist(o, 'submitted', 'client:' || (select user_id from profiles where email = 'owner.tashkent@demo.test'), pg_temp.at(d - 2, '10:15'));
  perform pg_temp.demo_confirm(o, pg_temp.at(d - 2, '14:10'));
  update orders set exchange_error_code = 'contract_closed',
         exchange_error_message = 'Договор EXP-ДЕМО-03/2026 в 1С помечен как закрытый, счёт не создан',
         exchange_attempts = 1 where id = o;
  perform pg_temp.demo_hist(o, 'confirmed', '1c', pg_temp.at(d - 2, '14:12'),
    'Ошибка 1С [contract_closed]: Договор EXP-ДЕМО-03/2026 в 1С помечен как закрытый, счёт не создан');

  -- CRM «Продажи»: ещё три тенговых дистрибьютора (без заказов), этапы, следующие шаги, показатели территорий за 6 месяцев
  for r in select * from (values
    ('demo-cp-krg', 'demo-ct-krg', 'ТОО «Демо Дистрибуция Караганда»', '000000000004', 'Д-ДЕМО-04/2026'),
    ('demo-cp-akt', 'demo-ct-akt', 'ТОО «Демо Логистик Актобе»', '000000000005', 'Д-ДЕМО-05/2026'),
    ('demo-cp-trz', 'demo-ct-trz', 'ТОО «Демо Маркет Тараз»', '000000000006', 'Д-ДЕМО-06/2026')
  ) as x(cpg, ctg, name, bin, num) loop
    with c as (
      insert into counterparties (tenant_id, guid_1c, name, bin, country) values (t, r.cpg, r.name, r.bin, 'Казахстан') returning id
    )
    insert into contracts (tenant_id, guid_1c, counterparty_id, number, contract_date, currency, price_type_id, payment_delay_days, credit_limit)
    select t, r.ctg, c.id, r.num, date '2026-03-01', 'KZT', pt_kzt, 14, 8000000 from c;
  end loop;

  insert into crm_accounts (counterparty_id, tenant_id, stage, territory, owner_user_id, next_action, next_action_date)
  select cp.id, t, x.stage, x.terr, (select user_id from profiles where email = 'manager@demo.test'), x.act, d + x.dd
  from (values
    ('demo-cp-alm', 'growth', 'Алматы и Алматинская обл.', 'Согласовать ввод вафельных тортов в сеть «Демо-Маркет»', 3),
    ('demo-cp-shy', 'risk', 'Шымкент, Туркестанская обл.', 'Встреча по графику погашения долга', -2),
    ('demo-cp-tas', 'active', 'Ташкент', 'Проверить закрытие договора в 1С и переотправить заказ', 0),
    ('demo-cp-krg', 'active', 'Караганда, Темиртау', 'Обсудить план на квартал и новинки', 7),
    ('demo-cp-akt', 'onboarding', 'Актобе', null, null),
    ('demo-cp-trz', 'growth', 'Тараз, Жамбылская обл.', 'Выезд в точки с торговым представителем', 1)
  ) as x(cpg, stage, terr, act, dd)
  join counterparties cp on cp.guid_1c = x.cpg;

  -- АКБ растёт/падает по месяцам; sell-out = АКБ × средняя продажа в точку
  insert into territory_stats (counterparty_id, month, tenant_id, okb, akb, sellout_amount, currency, comment)
  select cp.id, (date_trunc('month', d) - make_interval(months => g))::date, t,
         x.okb, greatest(0, x.akb + x.step * (6 - g))::int,
         round(greatest(0, x.akb + x.step * (6 - g)) * (x.avg + x.avg_step * (6 - g)), 2),
         'KZT', case when g = 1 then 'Отчёт дистрибьютора (демо)' end
  from (values
    ('demo-cp-alm', 1450, 820, 24, 41000, 600),
    ('demo-cp-shy', 900, 610, -28, 36500, -900),
    ('demo-cp-krg', 700, 395, 9, 38800, 350),
    ('demo-cp-akt', 520, 120, 31, 29500, 1200),
    ('demo-cp-trz', 610, 300, 18, 45200, 250)
  ) as x(cpg, okb, akb, step, avg, avg_step)
  join counterparties cp on cp.guid_1c = x.cpg
  cross join generate_series(1, 6) g;

  insert into territory_stats (counterparty_id, month, tenant_id, okb, akb, sellout_amount, currency)
  select cp_tas, (date_trunc('month', d) - make_interval(months => g))::date, t, 380, 210 + 6 * (6 - g), (210 + 6 * (6 - g)) * 95, 'USD'
  from generate_series(1, 6) g;

  insert into crm_activities (tenant_id, counterparty_id, kind, body, created_by, created_at)
  select t, cp.id, x.kind, x.body, (select user_id from profiles where email = 'manager@demo.test'), now() - make_interval(days => x.ago)
  from (values
    ('demo-cp-alm', 'call', 'Договорились о расширении ассортимента тортов в 40 точках сети.', 4),
    ('demo-cp-alm', 'visit', 'Выезд с ТП по Алмалинскому району: выкладка в порядке, нет ореховых вафель 450 г.', 12),
    ('demo-cp-shy', 'call', 'Долг у лимита. Обещали оплату до конца недели, просят отсрочку на новый заказ.', 3),
    ('demo-cp-shy', 'note', 'АКБ падает второй месяц: ушёл крупный ТП в конкурирующую дистрибуцию.', 20),
    ('demo-cp-trz', 'meeting', 'Встреча в офисе: план +40 точек к весне, нужна POS-поддержка.', 6),
    ('demo-cp-akt', 'message', 'Отправили договор и инструкцию по входу на портал.', 2)
  ) as x(cpg, kind, body, ago)
  join counterparties cp on cp.guid_1c = x.cpg;

  -- Сальдо взаиморасчётов (как будто пришло из 1С)
  insert into balances (tenant_id, contract_id, as_of, currency, debt, advance, overdue) values
    (t, ct_alm, now() - interval '7 minutes', 'KZT',
     (select coalesce(sum(invoice_amount - paid_amount), 0) from orders where contract_id = ct_alm and status in ('shipped')), 0, 0),
    (t, ct_shy, now() - interval '7 minutes', 'KZT', 4870000, 0, 0),
    (t, ct_tas, now() - interval '7 minutes', 'USD',
     (select coalesce(sum(invoice_amount - paid_amount), 0) from orders where contract_id = ct_tas and status = 'shipped'), 0,
     (select coalesce(sum(invoice_amount - paid_amount), 0) from orders where contract_id = ct_tas and status = 'shipped'));
end $$;

select 'Демо-данные загружены' as result,
       (select count(*) from counterparties where guid_1c like 'demo-%') as kontragentov,
       (select count(*) from products where guid_1c like 'demo-%') as tovarov,
       (select count(*) from orders o join counterparties c on c.id = o.counterparty_id where c.guid_1c like 'demo-%') as zakazov;
