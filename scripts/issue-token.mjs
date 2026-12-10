// Выпуск токена для 1С на боевой базе: node scripts/issue-token.mjs "КФ «Сауле»" "1С сервер"
// Токен печатается один раз, в базе хранится только его хеш.
import postgres from 'postgres';
import { createHash, randomBytes } from 'node:crypto';

const [tenantName, tokenName = '1С'] = process.argv.slice(2);
if (!tenantName || !process.env.DATABASE_URL) {
  console.error('Использование: DATABASE_URL=... node scripts/issue-token.mjs "<арендатор>" "<имя токена>"');
  process.exit(1);
}
const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1 });
let [tenant] = await sql`select id from tenants where name = ${tenantName}`;
if (!tenant) [tenant] = await sql`insert into tenants (name) values (${tenantName}) returning id`;
const token = randomBytes(32).toString('base64url');
await sql`insert into integration_tokens (tenant_id, name, token_hash)
          values (${tenant.id}, ${tokenName}, ${createHash('sha256').update(token).digest('hex')})`;
console.log(`Арендатор: ${tenantName} (${tenant.id})`);
console.log(`Токен для 1С (сохраните, повторно не показывается):\n${token}`);
await sql.end();
