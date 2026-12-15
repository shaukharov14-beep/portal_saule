-- Демо-менеджер с полными правами (роль admin: все разделы портала + добавление сотрудников фабрики).
-- Вход: manager@demo.test, код на экране (на стенде AUTH_SHOW_CODE=1).
-- Можно выполнять повторно. Удаляется вместе с остальными демо-данными: db/demo-remove.sql.
do $$
declare t uuid;
begin
  select id into t from public.tenants order by created_at limit 1;
  if t is null then raise exception 'В базе нет арендатора: сначала выполните db/supabase-setup.sql'; end if;
  insert into public.profiles (tenant_id, role, full_name, email, phone)
  values (t, 'admin', 'Менеджер Демо', 'manager@demo.test', '+7 700 000 00 00')
  on conflict (tenant_id, lower(email)) where email is not null
  do update set role = 'admin', counterparty_id = null, client_role = null, active = true;
end $$;

select user_id, role, full_name, email, active from public.profiles where email = 'manager@demo.test';
