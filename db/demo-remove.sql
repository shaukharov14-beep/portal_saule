-- Удаляет все демо-данные (guid_1c 'demo-…', пользователи @demo.test). Выполнить в Supabase → SQL Editor.
-- Реальные данные из 1С и ваши пользователи не затрагиваются.

do $$
declare cps uuid[]; usr uuid[];
begin
  select array_agg(id) into cps from counterparties where guid_1c like 'demo-%';
  select array_agg(user_id) into usr from profiles where email like '%@demo.test' or counterparty_id = any(coalesce(cps, '{}'));

  -- Аналитика (если миграция 0004 применена).
  if to_regclass('public.sales_history') is not null then
    execute 'delete from sales_history where counterparty_id = any($1)' using coalesce(cps, '{}');
    execute 'delete from marketing_expenses where counterparty_id = any($1)' using coalesce(cps, '{}');
    execute 'delete from product_costs where product_id in (select id from products where guid_1c like ''demo-%'')';
    execute 'update analytics_settings set updated_by = null where updated_by = any($1)' using coalesce(usr, '{}');
    execute 'update marketing_expenses set created_by = null where created_by = any($1)' using coalesce(usr, '{}');
    execute 'update sales_history set uploaded_by = null where uploaded_by = any($1)' using coalesce(usr, '{}');
    execute 'update product_costs set uploaded_by = null where uploaded_by = any($1)' using coalesce(usr, '{}');
  end if;
  -- CRM (если миграция 0005 применена).
  if to_regclass('public.crm_accounts') is not null then
    execute 'delete from crm_activities where counterparty_id = any($1)' using coalesce(cps, '{}');
    execute 'delete from territory_stats where counterparty_id = any($1)' using coalesce(cps, '{}');
    execute 'delete from crm_accounts where counterparty_id = any($1)' using coalesce(cps, '{}');
    execute 'update crm_accounts set owner_user_id = null where owner_user_id = any($1)' using coalesce(usr, '{}');
    execute 'update crm_accounts set updated_by = null where updated_by = any($1)' using coalesce(usr, '{}');
    execute 'update crm_activities set created_by = null where created_by = any($1)' using coalesce(usr, '{}');
    execute 'update territory_stats set updated_by = null where updated_by = any($1)' using coalesce(usr, '{}');
  end if;

  delete from sellout_lines where upload_id in (select id from sellout_uploads where counterparty_id = any(coalesce(cps, '{}')));
  delete from sellout_uploads where counterparty_id = any(coalesce(cps, '{}')) or uploaded_by = any(coalesce(usr, '{}'));
  delete from documents where counterparty_id = any(coalesce(cps, '{}'))
     or order_id in (select id from orders where counterparty_id = any(coalesce(cps, '{}')));
  delete from orders where counterparty_id = any(coalesce(cps, '{}'));
  delete from agreements where counterparty_id = any(coalesce(cps, '{}'));
  delete from payments where counterparty_id = any(coalesce(cps, '{}'));
  delete from balances where contract_id in (select id from contracts where counterparty_id = any(coalesce(cps, '{}')));
  delete from cart_items where user_id = any(coalesce(usr, '{}'))
     or contract_id in (select id from contracts where counterparty_id = any(coalesce(cps, '{}')));
  delete from counterparty_files where counterparty_id = any(coalesce(cps, '{}'))
     or uploaded_by = any(coalesce(usr, '{}')) or deleted_by = any(coalesce(usr, '{}'));
  delete from counterparty_profiles where counterparty_id = any(coalesce(cps, '{}'));
  update counterparty_profiles set updated_by = null where updated_by = any(coalesce(usr, '{}'));
  delete from sessions where user_id = any(coalesce(usr, '{}'));
  delete from login_codes where user_id = any(coalesce(usr, '{}'));
  delete from profiles where user_id = any(coalesce(usr, '{}'));
  delete from spec_counters where contract_id in (select id from contracts where counterparty_id = any(coalesce(cps, '{}')));
  delete from contracts where counterparty_id = any(coalesce(cps, '{}'));
  delete from counterparties where id = any(coalesce(cps, '{}'));
  delete from cart_items where product_id in (select id from products where guid_1c like 'demo-%');
  delete from prices where product_id in (select id from products where guid_1c like 'demo-%');
  delete from products where guid_1c like 'demo-%';
  delete from price_types where guid_1c like 'demo-%';
end $$;

select 'Демо-данные удалены' as result;
