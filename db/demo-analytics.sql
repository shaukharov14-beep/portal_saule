-- Демо-данные для дашборда: веса и себестоимость демо-товаров, история продаж, маркетинговые затраты, курс USD.
-- Выполнить в Supabase → SQL Editor целиком ПОСЛЕ db/demo-data.sql и миграции 0004_analytics.sql.
-- Удаляется вместе с остальными демо-данными: db/demo-remove.sql. В рабочей базе не выполнять.

do $$
declare
  t uuid;
  y int := extract(year from (now() at time zone 'Asia/Almaty'))::int;
  cur_m int := extract(month from (now() at time zone 'Asia/Almaty'))::int;
  r record; m int;
begin
  select id into t from tenants order by created_at limit 1;
  if not exists (select 1 from counterparties where guid_1c = 'demo-cp-alm') then
    raise exception 'Сначала выполните db/demo-data.sql';
  end if;

  -- Вес нетто единицы (кг) — в рабочей базе приходит из 1С.
  update products p set weight_net = x.w from (values
    ('W-200-SL', 0.2), ('W-200-CH', 0.2), ('W-200-LM', 0.2), ('W-450-NT', 0.45), ('W-KG-AS', 1),
    ('C-400-SG', 0.4), ('C-400-OT', 0.4), ('C-300-CC', 0.3), ('C-250-KR', 0.25), ('T-350-CL', 0.35), ('T-450-GL', 0.45)
  ) as x(sku, w) where p.guid_1c = 'demo-' || x.sku;

  -- Себестоимость: 58% от оптовой цены в тенге (с НДС), действует с 1 января.
  insert into product_costs (tenant_id, product_id, valid_from, cost)
  select t, pr.product_id, make_date(y, 1, 1), round(pr.price * 0.58, 2)
  from prices pr join price_types pt on pt.id = pr.price_type_id and pt.guid_1c = 'demo-pt-kzt'
  on conflict do nothing;

  -- Курс USD (если курсов из 1С ещё нет).
  if not exists (select 1 from currency_rates where tenant_id = t and currency = 'USD') then
    insert into currency_rates (tenant_id, currency, rate_date, rate) values (t, 'USD', make_date(y - 1, 1, 1), 505);
  end if;

  -- История продаж, т в месяц: прошлый год (база плана) и текущий год до сентября (дальше — реализации из 1С).
  -- Сумма без НДС: тенговые контрагенты ~2 300 ₸/кг, экспорт ~1 560 ₸/кг.
  for r in select * from (values ('demo-cp-alm', 1.5, 2.1, 2300), ('demo-cp-shy', 0.6, 0.7, 2250), ('demo-cp-tas', 4.0, 4.5, 1560)) as x(g, prev, now_t, price) loop
    for m in 1..12 loop
      insert into sales_history (tenant_id, counterparty_id, month, weight_kg, amount_kzt)
      select t, c.id, make_date(y - 1, m, 1), round((r.prev * (0.85 + 0.3 * ((m * 7) % 5) / 4.0)) * 1000, 3),
             round(r.prev * (0.85 + 0.3 * ((m * 7) % 5) / 4.0) * 1000 * r.price * 0.95, 2)
      from counterparties c where c.guid_1c = r.g
      on conflict do nothing;
      if m <= least(9, cur_m - 1) then
        insert into sales_history (tenant_id, counterparty_id, month, weight_kg, amount_kzt)
        select t, c.id, make_date(y, m, 1), round((r.now_t * (0.85 + 0.3 * ((m * 3) % 5) / 4.0)) * 1000, 3),
               round(r.now_t * (0.85 + 0.3 * ((m * 3) % 5) / 4.0) * 1000 * r.price, 2)
        from counterparties c where c.guid_1c = r.g
        on conflict do nothing;
      end if;
    end loop;
  end loop;

  -- Маркетинговые затраты.
  insert into marketing_expenses (tenant_id, counterparty_id, title, kind, period_from, period_to, amount_kzt, status)
  select t, c.id, x.title, x.kind, make_date(y, x.m1, 1), (make_date(y, x.m2, 1) + interval '1 month - 1 day')::date, x.amount, x.status
  from (values
    ('demo-cp-alm', 'Ретро-бонус 3% за выполнение квартального плана', 'bonus', 10, 12, 450000, 'fact'),
    ('demo-cp-alm', 'Выкладка в сети «Демо-маркет»', 'promo', 12, 12, 300000, 'plan'),
    ('demo-cp-shy', 'Дегустации в супермаркетах', 'tasting', 11, 11, 150000, 'fact'),
    ('demo-cp-tas', 'Выставка в Ташкенте', 'event', 9, 9, 1200000, 'fact'),
    ('demo-cp-tas', 'POS-материалы для дистрибьютора', 'pos', 12, 12, 250000, 'plan')
  ) as x(g, title, kind, m1, m2, amount, status)
  join counterparties c on c.guid_1c = x.g;
end $$;

select 'Демо-аналитика загружена' as result,
       (select count(*) from product_costs pc join products p on p.id = pc.product_id where p.guid_1c like 'demo-%') as sebestoimost,
       (select count(*) from sales_history h join counterparties c on c.id = h.counterparty_id where c.guid_1c like 'demo-%') as istoriya,
       (select count(*) from marketing_expenses e join counterparties c on c.id = e.counterparty_id where c.guid_1c like 'demo-%') as marketing;
