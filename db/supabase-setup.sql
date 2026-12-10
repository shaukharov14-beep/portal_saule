-- Тестовый стенд на Supabase. Выполнить в SQL Editor ПОСЛЕ db/migrations/0001_init.sql.
-- 1) Закрывает таблицы от публичного API Supabase (anon key): портал подключается к базе напрямую
--    как владелец таблиц, RLS ему не мешает.
-- 2) Создаёт арендатора и токен для 1С. Токен показывается один раз в результате запроса —
--    скопируйте его и передайте 1С-программисту. В базе хранится только его хеш.

do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

with tenant as (
  insert into tenants (name) values ('КФ «Сауле»') returning id
),
tok as (
  select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '') as token
),
ins as (
  insert into integration_tokens (tenant_id, name, token_hash)
  select tenant.id, '1С тест', encode(sha256(convert_to(tok.token, 'UTF8')), 'hex')
  from tenant, tok
  returning id
)
select tok.token as token_dlya_1c from tok, ins;
