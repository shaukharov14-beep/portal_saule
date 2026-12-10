-- Портал: вход по коду, сессии, корзина. Выполнять после 0001_init.sql.

-- Один email — один пользователь внутри арендатора.
create unique index profiles_email on profiles (tenant_id, lower(email)) where email is not null;

-- Одноразовые коды входа. Хранится только хеш кода.
create table login_codes (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenants(id),
  user_id     uuid not null references profiles(user_id),
  code_hash   text not null,
  attempts    integer not null default 0,
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index login_codes_user on login_codes (user_id, created_at desc);

-- Сессии: в cookie — случайный токен, в базе — его sha256.
create table sessions (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenants(id),
  user_id       uuid not null references profiles(user_id),
  token_hash    text not null unique,
  user_agent    text,
  created_at    timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  expires_at    timestamptz not null,
  revoked_at    timestamptz
);

-- Корзина: у каждого пользователя своя по каждому договору. Цены не хранятся — считаются при показе и при отправке.
create table cart_items (
  user_id      uuid not null references profiles(user_id) on delete cascade,
  contract_id  uuid not null references contracts(id),
  product_id   uuid not null references products(id),
  qty          numeric(15,3) not null check (qty > 0),
  updated_at   timestamptz not null default now(),
  primary key (user_id, contract_id, product_id)
);

alter table login_codes enable row level security;
alter table sessions enable row level security;
alter table cart_items enable row level security;
