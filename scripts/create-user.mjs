// Создаёт сотрудника фабрики (первого администратора — только так; дальше — через портал).
// DATABASE_URL=... node scripts/create-user.mjs admin you@saulecompany.com "Фамилия Имя"
import postgres from 'postgres';

const [role, email, ...nameParts] = process.argv.slice(2);
const fullName = nameParts.join(' ').trim();
if (!['admin', 'manager'].includes(role) || !email?.includes('@') || !fullName) {
  console.error('Использование: node scripts/create-user.mjs admin|manager email "ФИО"');
  process.exit(1);
}
const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1 });
const [tenant] = await sql`select id from tenants order by created_at limit 1`;
if (!tenant) { console.error('В базе нет арендатора: сначала выполните миграции и настройку'); process.exit(1); }
const [row] = await sql`
  insert into profiles (tenant_id, role, full_name, email)
  values (${tenant.id}, ${role}, ${fullName}, ${email.trim().toLowerCase()})
  on conflict (tenant_id, lower(email)) where email is not null do update set role = excluded.role, active = true
  returning user_id`;
console.log(`Готово: ${fullName} <${email}> — ${role}, id ${row.user_id}. Вход по коду на email.`);
await sql.end();
