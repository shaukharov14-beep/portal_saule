// Демо-данные для тестового стенда: 2 контрагента, договоры KZT и USD, товары, цены, сальдо,
// соглашение о скидке, пользователи и пара заказов. Все объекты помечены guid_1c = 'demo-…'.
//   DATABASE_URL=... node scripts/seed-demo.mjs            — создать
//   DATABASE_URL=... node scripts/seed-demo.mjs --remove   — удалить всё демо (перед подключением реальных данных)
// Только для тестового стенда: в рабочей базе не запускать.
import postgres from 'postgres';

const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1 });
const [tenant] = await sql`select id from tenants order by created_at limit 1`;
if (!tenant) { console.error('В базе нет арендатора'); process.exit(1); }
const T = tenant.id;

if (process.argv.includes('--remove')) {
  await sql.begin(async (tx) => {
    const cps = (await tx`select id from counterparties where tenant_id = ${T} and guid_1c like 'demo-%'`).map((r) => r.id);
    if (cps.length) {
      const users = (await tx`select user_id from profiles where counterparty_id in ${tx(cps)} or email like '%@demo.test'`).map((r) => r.user_id);
      const orders = (await tx`select id from orders where counterparty_id in ${tx(cps)}`).map((r) => r.id);
      const ags = (await tx`select id from agreements where counterparty_id in ${tx(cps)}`).map((r) => r.id);
      if (orders.length) await tx`delete from documents where order_id in ${tx(orders)}`;
      await tx`delete from documents where counterparty_id in ${tx(cps)}`;
      if (orders.length) await tx`delete from orders where id in ${tx(orders)}`;
      if (ags.length) await tx`delete from agreements where id in ${tx(ags)}`;
      await tx`delete from payments where counterparty_id in ${tx(cps)}`;
      await tx`delete from balances where contract_id in (select id from contracts where counterparty_id in ${tx(cps)})`;
      if (users.length) {
        await tx`delete from cart_items where user_id in ${tx(users)}`;
        await tx`delete from sessions where user_id in ${tx(users)}`;
        await tx`delete from login_codes where user_id in ${tx(users)}`;
        await tx`delete from profiles where user_id in ${tx(users)}`;
      }
      await tx`delete from cart_items where contract_id in (select id from contracts where counterparty_id in ${tx(cps)})`;
      await tx`delete from contracts where counterparty_id in ${tx(cps)}`;
      await tx`delete from counterparties where id in ${tx(cps)}`;
    }
    await tx`delete from prices where product_id in (select id from products where tenant_id = ${T} and guid_1c like 'demo-%')`;
    await tx`delete from products where tenant_id = ${T} and guid_1c like 'demo-%'`;
    await tx`delete from price_types where tenant_id = ${T} and guid_1c like 'demo-%'`;
  });
  console.log('Демо-данные удалены.');
  await sql.end();
  process.exit(0);
}

const [exists] = await sql`select 1 from counterparties where tenant_id = ${T} and guid_1c like 'demo-%' limit 1`;
if (exists) { console.log('Демо-данные уже есть. Чтобы пересоздать: --remove, затем снова.'); await sql.end(); process.exit(0); }

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty' }).format(new Date());
const monthStart = today.slice(0, 8) + '01';
const monthEnd = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7), 0)).toISOString().slice(0, 10);

await sql.begin(async (tx) => {
  const [ptKzt] = await tx`insert into price_types (tenant_id, guid_1c, name, currency) values (${T}, 'demo-pt-kzt', 'Оптовая KZT', 'KZT') returning id`;
  const [ptUsd] = await tx`insert into price_types (tenant_id, guid_1c, name, currency) values (${T}, 'demo-pt-usd', 'Экспорт USD', 'USD') returning id`;

  const [kz] = await tx`insert into counterparties (tenant_id, guid_1c, name, bin, country)
    values (${T}, 'demo-cp-kz', 'ТОО «Демо Дистрибуция Алматы»', '000000000001', 'Казахстан') returning id`;
  const [uz] = await tx`insert into counterparties (tenant_id, guid_1c, name, country)
    values (${T}, 'demo-cp-uz', 'OOO «Demo Savdo Toshkent»', 'Узбекистан') returning id`;

  const [ctKz] = await tx`insert into contracts (tenant_id, guid_1c, counterparty_id, number, contract_date, currency, price_type_id, payment_delay_days, credit_limit)
    values (${T}, 'demo-ct-kz', ${kz.id}, 'Д-ДЕМО-01/2026', '2026-01-10', 'KZT', ${ptKzt.id}, 14, 15000000) returning id`;
  const [ctUz] = await tx`insert into contracts (tenant_id, guid_1c, counterparty_id, number, contract_date, currency, price_type_id, payment_delay_days, credit_limit, incoterms, delivery_point)
    values (${T}, 'demo-ct-uz', ${uz.id}, 'EXP-DEMO-02/2026', '2026-02-01', 'USD', ${ptUsd.id}, 30, 50000, 'DAP Ташкент', 'Ташкент') returning id`;

  const products = [
    ['Вафли', 'demo-g-waf', 'Вафли «Демо» сливочные 200 г', 'W-200-SL', 24, 520, 0.62],
    ['Вафли', 'demo-g-waf', 'Вафли «Демо» шоколадные 200 г', 'W-200-CH', 24, 540, 0.64],
    ['Вафли', 'demo-g-waf', 'Вафли «Демо» лимонные 200 г', 'W-200-LM', 24, 520, 0.62],
    ['Вафли', 'demo-g-waf', 'Вафли «Демо» ореховые 450 г', 'W-450-NT', 12, 1090, 1.31],
    ['Вафли', 'demo-g-waf', 'Вафли весовые ассорти, кг', 'W-KG-AS', 5, 1850, 2.2],
    ['Печенье', 'demo-g-cook', 'Печенье «Демо» сахарное 400 г', 'C-400-SG', 16, 610, 0.74],
    ['Печенье', 'demo-g-cook', 'Печенье «Демо» овсяное 400 г', 'C-400-OT', 16, 690, 0.82],
    ['Печенье', 'demo-g-cook', 'Печенье «Демо» с какао 300 г', 'C-300-CC', 20, 560, 0.66],
    ['Печенье', 'demo-g-cook', 'Крекер «Демо» солёный 250 г', 'C-250-KR', 24, 430, 0.52],
    ['Вафельные торты', 'demo-g-cake', 'Вафельный торт «Демо» 350 г', 'T-350-CL', 10, 1250, 1.48],
    ['Вафельные торты', 'demo-g-cake', 'Вафельный торт «Демо» в глазури 450 г', 'T-450-GL', 8, 1640, 1.95],
  ];
  const ids = [];
  for (const [gname, gguid, name, sku, pack, kzt, usd] of products) {
    const [p] = await tx`insert into products (tenant_id, guid_1c, sku, name, group_guid_1c, group_name, unit, pack_qty, vat_rate)
      values (${T}, ${'demo-' + sku}, ${sku}, ${name}, ${gguid}, ${gname}, ${sku.includes('KG') ? 'кг' : 'шт'}, ${pack}, 12) returning id`;
    await tx`insert into prices (tenant_id, price_type_id, product_id, price, valid_from) values (${T}, ${ptKzt.id}, ${p.id}, ${kzt}, '2026-01-01')`;
    await tx`insert into prices (tenant_id, price_type_id, product_id, price, valid_from) values (${T}, ${ptUsd.id}, ${p.id}, ${usd}, '2026-01-01')`;
    ids.push(p.id);
  }

  await tx`insert into balances (tenant_id, contract_id, as_of, currency, debt, advance, overdue)
    values (${T}, ${ctKz.id}, now(), 'KZT', 4250000, 0, 0), (${T}, ${ctUz.id}, now(), 'USD', 12400, 0, 1530)`;

  const [ag] = await tx`insert into agreements (tenant_id, number, counterparty_id, scope, value_pct, valid_from, valid_to, status, initiator, client_accepted_at, factory_accepted_at)
    values (${T}, 'СК-ДЕМО-001', ${kz.id}, 'group', 5, ${monthStart}, ${monthEnd}, 'agreed', 'client', now(), now()) returning id`;
  await tx`insert into agreement_contracts (agreement_id, contract_id) values (${ag.id}, ${ctKz.id})`;
  await tx`insert into agreement_items (agreement_id, group_guid_1c) values (${ag.id}, 'demo-g-waf')`;

  const [buyer] = await tx`insert into profiles (tenant_id, role, counterparty_id, client_role, full_name, email)
    values (${T}, 'client', ${kz.id}, 'buyer', 'Айгерим Демо', 'buyer.almaty@demo.test') returning user_id`;
  await tx`insert into profiles (tenant_id, role, counterparty_id, client_role, full_name, email)
    values (${T}, 'client', ${uz.id}, 'owner', 'Rustam Demo', 'owner.tashkent@demo.test')`;
  const [mgr] = await tx`insert into profiles (tenant_id, role, full_name, email)
    values (${T}, 'manager', 'Менеджер Демо', 'manager@demo.test') returning user_id`;

  // Заказ, по которому 1С уже выставила счёт.
  const [o1] = await tx`insert into orders (tenant_id, counterparty_id, contract_id, currency, order_date, status, total, created_by, confirmed_by, confirmed_at, invoice_guid_1c, invoice_number, invoice_date, invoice_amount)
    values (${T}, ${kz.id}, ${ctKz.id}, 'KZT', ${monthStart}, 'invoiced', 1004290, ${buyer.user_id}, ${mgr.user_id}, now() - interval '3 days', 'demo-inv-1', 'СЧ-000412', ${monthStart}, 1004290) returning id`;
  await tx`insert into order_lines (order_id, line_no, product_id, qty, base_price, discount_pct, price, amount, agreement_id) values
    (${o1.id}, 1, ${ids[0]}, 960, 520, 5, 494, 474240, ${ag.id}),
    (${o1.id}, 2, ${ids[5]}, 640, 610, 0, 610, 390400, null),
    (${o1.id}, 3, ${ids[9]}, 110, 1250, 0, 1250, 137500, null),
    (${o1.id}, 4, ${ids[8]}, 5, 430, 0, 430, 2150, null)`;
  await tx`insert into order_status_history (order_id, status, actor, comment, created_at) values
    (${o1.id}, 'submitted', ${'client:' + buyer.user_id}, null, now() - interval '4 days'),
    (${o1.id}, 'confirmed', ${'manager:' + mgr.user_id}, null, now() - interval '3 days'),
    (${o1.id}, 'invoiced', '1c', 'Счёт № СЧ-000412', now() - interval '3 days')`;
  await tx`insert into documents (tenant_id, kind, guid_1c, number, doc_date, order_id, counterparty_id, contract_id, invoice_guid_1c, amount, currency)
    values (${T}, 'invoice', 'demo-inv-1', 'СЧ-000412', ${monthStart}, ${o1.id}, ${kz.id}, ${ctKz.id}, 'demo-inv-1', 1004290, 'KZT')`;

  // Заказ, ожидающий подтверждения менеджера.
  const [o2] = await tx`insert into orders (tenant_id, counterparty_id, contract_id, currency, status, total, created_by, comment)
    values (${T}, ${kz.id}, ${ctKz.id}, 'KZT', 'submitted', 335840, ${buyer.user_id}, 'Отгрузка до пятницы, склад на Рыскулова') returning id`;
  await tx`insert into order_lines (order_id, line_no, product_id, qty, base_price, discount_pct, price, amount, agreement_id) values
    (${o2.id}, 1, ${ids[1]}, 480, 540, 5, 513, 246240, ${ag.id}),
    (${o2.id}, 2, ${ids[7]}, 160, 560, 0, 560, 89600, null)`;
  await tx`insert into order_status_history (order_id, status, actor) values (${o2.id}, 'submitted', ${'client:' + buyer.user_id})`;
});

console.log(`Демо-данные созданы. Входы (код по email):
  контрагент KZT:  buyer.almaty@demo.test
  контрагент USD:  owner.tashkent@demo.test (есть просрочка → заказы на согласование)
  менеджер:        manager@demo.test`);
await sql.end();
