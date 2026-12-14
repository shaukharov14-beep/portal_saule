-- Один дистрибьютор — одна запись от кандидата до клиента.
-- Кандидат заводится на портале как контрагент без кода 1С (source = 'portal', client_since пусто).
-- После подписания договора на портале он становится клиентом (client_since), а 1С забирает его через обмен
-- (GET /api/1c/v1/counterparties/pending) и сообщает свой GUID (POST .../counterparties/{id}/created).
-- Кандидаты из distributor_candidates (0009) переносятся в контрагентов, таблица удаляется.
-- Выполнять после 0009. Схема указана явно (public.), как потребовал SQL Editor Supabase.

-- Можно выполнять повторно: уже сделанные шаги пропускаются.

alter table public.counterparties alter column guid_1c drop not null;   -- уникальность (tenant_id, guid_1c) допускает несколько пустых
alter table public.counterparties add column if not exists source text not null default '1c' check (source in ('1c', 'portal'));
alter table public.counterparties add column if not exists client_since timestamptz;  -- с какого момента клиент; пусто — кандидат
alter table public.counterparties add column if not exists onec_error text;           -- 1С не смогла создать контрагента; менеджер исправляет и повторяет
alter table public.counterparties add column if not exists created_at timestamptz not null default now();
update public.counterparties set client_since = updated_at where client_since is null and source = '1c';  -- всё, что пришло из 1С, — клиенты
-- Новые записи из 1С и из отчёта о реализации — сразу клиенты; кандидаты портала ставят client_since = null явно.
alter table public.counterparties alter column client_since set default now();

-- Воронка: этапы кандидата перед этапами клиента.
alter table public.crm_accounts drop constraint if exists crm_accounts_stage_check;
alter table public.crm_accounts add constraint crm_accounts_stage_check
  check (stage in ('lead', 'talks', 'monitoring', 'declined', 'onboarding', 'active', 'growth', 'risk', 'pause'));
alter table public.crm_accounts add column if not exists contacts text;   -- ЛПР, телефон, адрес, сайт (п. 10 шаблона оценки)
alter table public.crm_accounts add column if not exists notes text;      -- комментарии и условия работы (п. 11)

-- Перенос кандидатов (только если таблица 0009 ещё есть).
do $mig$
begin
if to_regclass('public.distributor_candidates') is null then return; end if;

alter table public.counterparties add column if not exists tmp_candidate_id uuid;

insert into public.counterparties (tenant_id, name, source, client_since, tmp_candidate_id, created_at, updated_at)
select tenant_id, name, 'portal', null, id, created_at, updated_at
from public.distributor_candidates where counterparty_id is null;

-- Кандидат, уже связанный с контрагентом, сливается с ним.
update public.counterparties c set tmp_candidate_id = d.id
from public.distributor_candidates d where d.counterparty_id = c.id and c.tmp_candidate_id is null;

insert into public.crm_accounts (counterparty_id, tenant_id, stage, territory, contacts, notes, updated_at, updated_by)
select c.id, d.tenant_id,
       case d.status when 'new' then 'lead' when 'talks' then 'talks' when 'monitoring' then 'monitoring'
                     when 'declined' then 'declined' else 'talks' end,
       d.city, d.contacts, d.comment, d.updated_at, d.updated_by
from public.distributor_candidates d join public.counterparties c on c.tmp_candidate_id = d.id
where c.source = 'portal'
on conflict (counterparty_id) do nothing;

insert into public.crm_accounts (counterparty_id, tenant_id, stage, territory, contacts, notes, updated_by)
select c.id, d.tenant_id, 'active', d.city, d.contacts, d.comment, d.updated_by
from public.distributor_candidates d join public.counterparties c on c.tmp_candidate_id = d.id
where c.source = '1c'
on conflict (counterparty_id) do update set
  territory = coalesce(public.crm_accounts.territory, excluded.territory),
  contacts = coalesce(public.crm_accounts.contacts, excluded.contacts),
  notes = coalesce(public.crm_accounts.notes, excluded.notes);

insert into public.counterparty_profiles (counterparty_id, tenant_id, business, updated_by)
select c.id, d.tenant_id, d.business, d.updated_by
from public.distributor_candidates d join public.counterparties c on c.tmp_candidate_id = d.id
on conflict (counterparty_id) do update set business = excluded.business
  where public.counterparty_profiles.business = '{}'::jsonb;

alter table public.counterparties drop column tmp_candidate_id;
drop table public.distributor_candidates;
end
$mig$;

create index if not exists counterparties_onec_pending on public.counterparties (tenant_id)
  where guid_1c is null and client_since is not null and not deleted;
