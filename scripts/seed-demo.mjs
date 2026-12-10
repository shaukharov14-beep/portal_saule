// Демо-данные для тестового стенда — выполняет db/demo-data.sql (с --analytics — db/demo-analytics.sql, с --remove — db/demo-remove.sql).
// Те же файлы можно вставить в Supabase → SQL Editor. В рабочей базе не запускать.
//   DATABASE_URL=... node scripts/seed-demo.mjs [--analytics | --remove]
import postgres from 'postgres';
import { readFileSync } from 'node:fs';

const file = process.argv.includes('--remove') ? 'demo-remove.sql'
  : process.argv.includes('--analytics') ? 'demo-analytics.sql' : 'demo-data.sql';
const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1, onnotice: () => {} });
try {
  const res = await sql.unsafe(readFileSync(new URL(`../db/${file}`, import.meta.url), 'utf8'));
  const last = Array.isArray(res.at?.(-1)) ? res.at(-1) : res;
  console.log(last[0] ?? 'готово');
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await sql.end();
}
