# Портал контрагентов КФ «Сауле»

Кабинет для дистрибьюторов и экспортных контрагентов: заказ, статус, документы из 1С, баланс, соглашения о скидках, sell-out.
1С:Бухгалтерия для Казахстана 3.0 остаётся учётной системой; обмен с ней — через API `/api/1c/v1` (контракт: [docs/API-1C.md](docs/API-1C.md)).

Стек: Next.js 16 (App Router) + Postgres. Код не привязан к хостингу: работает на VPS и на Vercel + Supabase как обычном Postgres.
Целевое размещение: VPS PS Cloud в Казахстане, `portal.saulecompany.com` (данные контрагентов хранятся в РК).

## Структура

| Путь | Что там |
| --- | --- |
| `db/migrations/0001_init.sql` | Схема базы (любой Postgres 15+) |
| `db/migrations/0002_portal.sql` | Вход по коду, сессии, корзина |
| `db/migrations/0003_profile.sql` | Профиль: анкета компании, должность пользователя, файлы контрагента |
| `src/app/(client)/` | Кабинет контрагента: главная, каталог, корзина, заказы, документы, баланс, профиль (анкета, контакты, файлы) |
| `src/app/manager/` | Рабочее место менеджера: сводка, заказы, обмен с 1С, контрагенты, сотрудники |
| `src/lib/portal/` | Каталог с ценами и скидками, корзина, заказы, кредитный контроль |
| `src/app/api/1c/v1/` | API обмена с 1С |
| `src/lib/onec/` | Логика обмена: справочники, заказы → счета, отгрузки, оплаты, сальдо |
| `scripts/local-db.mjs` | Локальная база в памяти для разработки |
| `scripts/test-exchange.mjs` | Сквозной тест обмена (имитирует запросы 1С) |
| `scripts/issue-token.mjs` | Выпуск токена для 1С |
| `scripts/create-user.mjs` | Первый администратор портала |
| `db/demo-data.sql`, `db/demo-remove.sql` | Демо-данные для стенда: вставить в Supabase → SQL Editor |
| `scripts/seed-demo.mjs` | То же из командной строки (`--remove` — удалить) |

## Локальный запуск и тест обмена

```bash
npm install
npm run db:local                       # окно 1: Postgres в памяти на :54329, токен 1С: local-test-token
DATABASE_URL=postgres://postgres:postgres@127.0.0.1:54329/postgres DATABASE_POOL_MAX=1 npm run dev   # окно 2
BASE_URL=http://localhost:3000 DATABASE_URL=postgres://postgres:postgres@127.0.0.1:54329/postgres npm run test:exchange  # окно 3
```

## Локальный запуск портала с демо-данными

```bash
npm run db:local                                                     # окно 1
export DATABASE_URL=postgres://postgres:postgres@127.0.0.1:54329/postgres
node scripts/seed-demo.mjs && node scripts/seed-demo.mjs --analytics && node scripts/create-user.mjs admin admin@demo.test "Админ Демо"
DATABASE_POOL_MAX=1 AUTH_SHOW_CODE=1 npm run dev                     # окно 2, http://localhost:3000
```

Входы: `buyer.almaty@demo.test` (KZT, заказы во всех статусах, скидки), `buyer.shymkent@demo.test` (долг у лимита),
`owner.tashkent@demo.test` (USD, просрочка, ошибка обмена), `manager@demo.test`, `admin@demo.test`. С `AUTH_SHOW_CODE=1` код входа показывается на экране.

## Работа без обмена с 1С

«1С вручную» в шапке менеджера (`/manager/manual`): выгрузка подтверждённых заказов в Excel для ввода в 1С, ввод счетов, накладных, оплат и сальдо из 1С. «Подключение клиента» (`/manager/manual/setup`): цены канала в каталог, договор на портале, доступ. Подробности — в `CLAUDE.md`.

## Развёртывание

**VPS (основной вариант).** Ubuntu 24.04: Node.js 22, Postgres 16, nginx, SSL Let's Encrypt, ежедневный бэкап базы и `FILES_DIR`. Сборка в GitHub Actions, выкладка на сервер по SSH.

**Тестовый стенд (Vercel + Supabase).** В Supabase выполнить в SQL Editor `db/migrations/0001_init.sql`, `db/migrations/0002_portal.sql`, `db/migrations/0003_profile.sql`, затем `db/supabase-setup.sql` (включает RLS и выдаёт токен для 1С); в Vercel задать `DATABASE_URL` (пулер, порт 6543). `FILES_DIR` не задавать — PDF хранятся в базе. Только тестовые данные и пользователи.

**Переезд с тестового стенда на VPS:** `pg_dump` из Supabase → `psql` на VPS, сменить `DATABASE_URL`, в 1С сменить базовый адрес. PDF переезжают вместе с базой.

**Токен для 1С:** `DATABASE_URL=... node scripts/issue-token.mjs "КФ «Сауле»" "1С сервер"` — передать программисту по защищённому каналу.
