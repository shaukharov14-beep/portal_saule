# Портал контрагентов КФ «Сауле»

Кабинет для дистрибьюторов и экспортных контрагентов: заказ, статус, документы из 1С, баланс, соглашения о скидках, sell-out.
1С:Бухгалтерия для Казахстана 3.0 остаётся учётной системой; обмен с ней — через API `/api/1c/v1` (контракт: [docs/API-1C.md](docs/API-1C.md)).

Стек: Next.js 16 (App Router) + Postgres. Код не привязан к хостингу: работает на VPS и на Vercel + Supabase как обычном Postgres.
Целевое размещение: VPS PS Cloud в Казахстане, `portal.saulecompany.com` (данные контрагентов хранятся в РК).

## Структура

| Путь | Что там |
| --- | --- |
| `db/migrations/0001_init.sql` | Схема базы (любой Postgres 15+) |
| `src/app/api/1c/v1/` | API обмена с 1С |
| `src/lib/onec/` | Логика обмена: справочники, заказы → счета, отгрузки, оплаты, сальдо |
| `scripts/local-db.mjs` | Локальная база в памяти для разработки |
| `scripts/test-exchange.mjs` | Сквозной тест обмена (имитирует запросы 1С) |
| `scripts/issue-token.mjs` | Выпуск токена для 1С |

## Локальный запуск и тест обмена

```bash
npm install
npm run db:local                       # окно 1: Postgres в памяти на :54329, токен 1С: local-test-token
DATABASE_URL=postgres://postgres:postgres@127.0.0.1:54329/postgres DATABASE_POOL_MAX=1 npm run dev   # окно 2
BASE_URL=http://localhost:3000 DATABASE_URL=postgres://postgres:postgres@127.0.0.1:54329/postgres npm run test:exchange  # окно 3
```

## Развёртывание

**VPS (основной вариант).** Ubuntu 24.04: Node.js 22, Postgres 16, nginx, SSL Let's Encrypt, ежедневный бэкап базы и `FILES_DIR`. Сборка в GitHub Actions, выкладка на сервер по SSH.

**Тестовый стенд (Vercel + Supabase).** В Supabase выполнить в SQL Editor `db/migrations/0001_init.sql`, затем `db/supabase-setup.sql` (включает RLS и выдаёт токен для 1С); в Vercel задать `DATABASE_URL` (пулер, порт 6543). `FILES_DIR` не задавать — PDF хранятся в базе. Только тестовые данные и пользователи.

**Переезд с тестового стенда на VPS:** `pg_dump` из Supabase → `psql` на VPS, сменить `DATABASE_URL`, в 1С сменить базовый адрес. PDF переезжают вместе с базой.

**Токен для 1С:** `DATABASE_URL=... node scripts/issue-token.mjs "КФ «Сауле»" "1С сервер"` — передать программисту по защищённому каналу.
