-- Оценка и подбор дистрибьюторов по шаблону директора по продажам «Оценка дистрибьюторов РК»:
-- кандидаты по городам, анкета из 11 параметров, балл 0–100 по 7 взвешенным критериям,
-- категория A/B/C/D, ранг в городе. Хозяин данных — портал. Выполнять после 0008.
-- Анкета кандидата хранится в том же формате, что анкета «О бизнесе» клиента
-- (counterparty_profiles.business), поэтому кандидатов и действующих клиентов можно сравнивать.

create table distributor_candidates (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references tenants(id),
  city             text not null,
  name             text not null,
  status           text not null default 'new' check (status in ('new', 'talks', 'monitoring', 'declined', 'connected')),
  business         jsonb not null default '{}'::jsonb,   -- ответы анкеты (ключи как в анкете «О бизнесе»)
  contacts         text,                                 -- ЛПР, телефон, адрес, сайт
  comment          text,                                 -- комментарии и условия работы
  counterparty_id  uuid references counterparties(id),   -- кем стал после подключения
  created_by       uuid references profiles(user_id),
  created_at       timestamptz not null default now(),
  updated_by       uuid references profiles(user_id),
  updated_at       timestamptz not null default now()
);
-- Повторная загрузка того же файла обновляет кандидата, а не дублирует его.
create unique index distributor_candidates_key on distributor_candidates (tenant_id, lower(city), lower(name));

-- Веса критериев (%) и целевые нормативы (значение на 100 баллов). null — значения по умолчанию из шаблона.
create table scoring_settings (
  tenant_id   uuid primary key references tenants(id),
  criteria    jsonb not null,          -- {"reps": {"weight": 25, "target": 40}, ...}
  updated_at  timestamptz not null default now(),
  updated_by  uuid references profiles(user_id)
);

alter table distributor_candidates enable row level security;
alter table scoring_settings enable row level security;
