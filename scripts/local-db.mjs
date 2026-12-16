// Локальная база для разработки и тестов обмена: PGlite (Postgres в памяти) на порту 54329.
// Применяет миграции, создаёт арендатора и тестовый токен 1С.
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const PORT = Number(process.env.LOCAL_DB_PORT ?? 54329);
const TOKEN = process.env.LOCAL_1C_TOKEN ?? 'local-test-token';

const db = await PGlite.create();
for (const m of ['0001_init.sql', '0002_portal.sql', '0003_profile.sql', '0004_analytics.sql', '0005_crm.sql', '0006_orders_flow.sql', '0007_marketing_agreements.sql', '0008_contracts_novelties.sql', '0009_distributor_scoring.sql']) {
  await db.exec(readFileSync(new URL(`../db/migrations/${m}`, import.meta.url), 'utf8'));
}
const { rows } = await db.query(`insert into tenants (name) values ('КФ «Сауле»') returning id`);
// 0010 заполняет каналы цен для существующих арендаторов — поэтому после создания арендатора.
await db.exec(readFileSync(new URL('../db/migrations/0010_pricing.sql', import.meta.url), 'utf8'));
await db.exec(readFileSync(new URL('../db/migrations/0011_sales_report.sql', import.meta.url), 'utf8'));
await db.exec(readFileSync(new URL('../db/migrations/0012_unified_counterparty.sql', import.meta.url), 'utf8'));
await db.exec(readFileSync(new URL('../db/migrations/0013_shipping_docs.sql', import.meta.url), 'utf8'));
await db.exec(readFileSync(new URL('../db/migrations/0014_change_log.sql', import.meta.url), 'utf8'));
await db.exec(readFileSync(new URL('../db/migrations/0015_contract_terms.sql', import.meta.url), 'utf8'));
await db.exec(readFileSync(new URL('../db/migrations/0016_crm_plans.sql', import.meta.url), 'utf8'));
await db.exec(readFileSync(new URL('../db/migrations/0017_daily_sales.sql', import.meta.url), 'utf8'));
await db.exec(readFileSync(new URL('../db/migrations/0018_prototype_modules.sql', import.meta.url), 'utf8'));
await db.exec(readFileSync(new URL('../db/migrations/0019_stage_inactive.sql', import.meta.url), 'utf8'));
await db.query(`insert into integration_tokens (tenant_id, name, token_hash) values ($1, 'local', $2)`, [
  rows[0].id,
  createHash('sha256').update(TOKEN).digest('hex'),
]);

const server = new PGLiteSocketServer({ db, port: PORT, host: '127.0.0.1', maxConnections: 10 });
await server.start();
console.log(`DATABASE_URL=postgres://postgres:postgres@127.0.0.1:${PORT}/postgres`);
console.log(`1C token: ${TOKEN}`);

const stop = async () => { await server.stop(); await db.close(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
