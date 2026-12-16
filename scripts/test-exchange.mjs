// Сквозной тест обмена с 1С: имитирует запросы 1С к API портала.
// Запуск: npm run db:local (в одном окне), npm run dev (в другом), затем
//   BASE_URL=http://localhost:3000 TOKEN=local-test-token DATABASE_URL=... npm run test:exchange
import assert from 'node:assert/strict';
import postgres from 'postgres';

const BASE = (process.env.BASE_URL ?? 'http://localhost:3000') + '/api/1c/v1';
const TOKEN = process.env.TOKEN ?? 'local-test-token';
const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1 });
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n').toString('base64');

let passed = 0;
async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.log(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
}

async function call(method, path, body, token = TOKEN) {
  const res = await fetch(BASE + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}
const post = (path, items) => call('POST', path, { items });

const g = {
  cpKz: 'cp-0001-kz', cpExp: 'cp-0002-uz',
  ptKzt: 'pt-opt-kzt', ptUsd: 'pt-exp-usd',
  ctKz: 'ct-0001', ctExp: 'ct-0002',
  pWaf: 'pr-wafer-200', pCook: 'pr-cookie-400',
};

console.log('Обмен с 1С: сквозной сценарий');

await step('ping с верным токеном', async () => {
  const r = await call('GET', '/ping');
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
});

await step('неверный токен → 401', async () => {
  const r = await call('GET', '/ping', null, 'wrong');
  assert.equal(r.status, 401);
});

// Контрагент и товар, созданные из отчёта 1С о реализации до обмена (история продаж).
const [{ id: tenant0 }] = await sql`select id from tenants limit 1`;
const [reportCp] = await sql`
  insert into counterparties (tenant_id, guid_1c, name, channel)
  values (${tenant0}, 'report:тоо дистрибьютор алматы', 'ТОО «Дистрибьютор Алматы»', 'Дистрибьюторы') returning id`;
const [reportProd] = await sql`
  insert into products (tenant_id, guid_1c, name, unit, weight_net)
  values (${tenant0}, 'report:печенье овсяное 400 г', 'Печенье овсяное 400 г', 'шт', 0.4) returning id`;

await step('контрагенты: 2 приняты, 1 отклонён валидацией', async () => {
  const r = await post('/counterparties', [
    { guid: g.cpKz, name: 'ТОО «Дистрибьютор Алматы»', bin: '123456789012', country: 'Казахстан' },
    { guid: g.cpExp, name: 'OOO «Toshkent Savdo»', country: 'Узбекистан' },
    { guid: 'cp-bad' },
  ]);
  assert.deepEqual(r.body.accepted, [g.cpKz, g.cpExp]);
  assert.equal(r.body.rejected[0].key, 'cp-bad');
  assert.equal(r.body.rejected[0].code, 'validation_error');
});

await step('контрагент из отчёта 1С получил настоящий GUID, дубля нет', async () => {
  const rows = await sql`select id, guid_1c, channel from counterparties where name = 'ТОО «Дистрибьютор Алматы»'`;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, reportCp.id);
  assert.equal(rows[0].guid_1c, g.cpKz);
  assert.equal(rows[0].channel, 'Дистрибьюторы');
});

await step('типы цен', async () => {
  const r = await post('/price-types', [
    { guid: g.ptKzt, name: 'Оптовая KZT', currency: 'KZT' },
    { guid: g.ptUsd, name: 'Экспорт USD', currency: 'usd' },
  ]);
  assert.equal(r.body.accepted.length, 2);
});

await step('договоры: неизвестный контрагент отклонён с понятной ошибкой', async () => {
  const r = await post('/contracts', [
    { guid: g.ctKz, counterparty_guid: g.cpKz, number: 'Д-15/2026', date: '2026-01-10', currency: 'KZT',
      price_type_guid: g.ptKzt, payment_delay_days: 14, credit_limit: 15000000 },
    { guid: g.ctExp, counterparty_guid: g.cpExp, number: 'EXP-03/2026', currency: 'USD',
      price_type_guid: g.ptUsd, payment_delay_days: 30, credit_limit: 50000, incoterms: 'DAP Ташкент' },
    { guid: 'ct-orphan', counterparty_guid: 'cp-missing', number: 'X', currency: 'KZT' },
  ]);
  assert.deepEqual(r.body.accepted, [g.ctKz, g.ctExp]);
  assert.equal(r.body.rejected[0].code, 'counterparty_not_found');
});

await step('номенклатура, цены, курсы', async () => {
  let r = await post('/products', [
    { guid: g.pWaf, sku: 'W-200', name: 'Вафли сливочные 200 г', group_guid: 'grp-waf', group_name: 'Вафли',
      unit: 'кор', pack_qty: 24, weight_net: 4.8, weight_gross: 5.3, vat_rate: 16 },
    { guid: g.pCook, sku: 'C-400', name: 'Печенье овсяное 400 г', group_guid: 'grp-cook', group_name: 'Печенье',
      unit: 'кор', pack_qty: 12, weight_net: 4.8, weight_gross: 5.4, vat_rate: 16 },
  ]);
  assert.equal(r.body.accepted.length, 2);
  r = await post('/prices', [
    { price_type_guid: g.ptKzt, product_guid: g.pWaf, price: 9600, valid_from: '2026-10-01' },
    { price_type_guid: g.ptKzt, product_guid: g.pCook, price: 8400, valid_from: '2026-10-01' },
    { price_type_guid: g.ptUsd, product_guid: g.pWaf, price: 18.5, valid_from: '2026-10-01' },
    { price_type_guid: g.ptUsd, product_guid: g.pCook, price: 16.2, valid_from: '2026-10-01' },
    { price_type_guid: g.ptUsd, product_guid: 'pr-missing', price: 1, valid_from: '2026-10-01' },
  ]);
  assert.equal(r.body.accepted.length, 4);
  assert.equal(r.body.rejected[0].code, 'product_not_found');
  r = await post('/currency-rates', [{ currency: 'USD', date: '2026-10-29', rate: 495.3 }]);
  assert.deepEqual(r.body.accepted, ['USD:2026-10-29']);
});

await step('повторная выгрузка не плодит дубли', async () => {
  await post('/products', [{ guid: g.pWaf, name: 'Вафли сливочные 200 г (новая упаковка)', unit: 'кор' }]);
  const [c] = await sql`select count(*)::int n, max(name) name from products where guid_1c = ${g.pWaf}`;
  assert.equal(c.n, 1);
  assert.match(c.name, /новая упаковка/);
});

await step('товар из отчёта 1С получил настоящий GUID, дубля нет', async () => {
  const rows = await sql`select id, guid_1c, unit from products where name = 'Печенье овсяное 400 г'`;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, reportProd.id);
  assert.equal(rows[0].guid_1c, g.pCook);
  assert.equal(rows[0].unit, 'кор');
});

// ───── Портал: клиент оформил заказ, менеджер подтвердил (имитация, интерфейс ещё не готов) ─────
const [{ tenant_id: tenantId }] = await sql`select tenant_id from contracts where guid_1c = ${g.ctExp}`;
async function makeConfirmedOrder(contractGuid, lines) {
  const [ct] = await sql`select id, counterparty_id, currency from contracts where guid_1c = ${contractGuid}`;
  const total = lines.reduce((s, l) => s + l.amount, 0);
  const [o] = await sql`
    insert into orders (tenant_id, counterparty_id, contract_id, currency, status, total, confirmed_at)
    values (${tenantId}, ${ct.counterparty_id}, ${ct.id}, ${ct.currency}, 'confirmed', ${total}, now())
    returning id, number`;
  let n = 1;
  for (const l of lines) {
    const [p] = await sql`select id from products where guid_1c = ${l.product}`;
    await sql`insert into order_lines (order_id, line_no, product_id, qty, base_price, discount_pct, price, amount)
              values (${o.id}, ${n++}, ${p.id}, ${l.qty}, ${l.base}, ${l.disc}, ${l.price}, ${l.amount})`;
  }
  return o.number;
}

const exportOrder = await makeConfirmedOrder(g.ctExp, [
  { product: g.pWaf, qty: 120, base: 18.5, disc: 10, price: 16.65, amount: 1998 },
  { product: g.pCook, qty: 60, base: 16.2, disc: 0, price: 16.2, amount: 972 },
]);

await step('pending отдаёт подтверждённый заказ с GUID-ами и строками', async () => {
  const r = await call('GET', '/orders/pending');
  assert.equal(r.status, 200);
  const o = r.body.orders.find((x) => x.order_id === exportOrder);
  assert.ok(o, 'заказ не найден в pending');
  assert.equal(o.contract_guid, g.ctExp);
  assert.equal(o.currency, 'USD');
  assert.equal(o.total, 2970);
  assert.equal(o.lines.length, 2);
  assert.deepEqual(
    { product_guid: o.lines[0].product_guid, base_price: o.lines[0].base_price, discount_pct: o.lines[0].discount_pct, price: o.lines[0].price },
    { product_guid: g.pWaf, base_price: 18.5, discount_pct: 10, price: 16.65 },
  );
});

const inv = { guid: 'inv-guid-0001', number: '000245', date: '2026-10-29', amount: 2970, currency: 'USD', pdf_base64: PDF };

await step('счёт записан, PDF сохранён, заказ → «Счёт выставлен»', async () => {
  const r = await call('POST', `/orders/${exportOrder}/invoice`, inv);
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'recorded');
  const [o] = await sql`select status, invoice_number from orders where number = ${exportOrder}`;
  assert.equal(o.status, 'invoiced');
  assert.equal(o.invoice_number, '000245');
  const [d] = await sql`select f.size_bytes from documents d join files f on f.id = d.file_id
                        where d.kind = 'invoice' and d.guid_1c = ${inv.guid}`;
  assert.ok(d.size_bytes > 0);
});

await step('повтор того же счёта безопасен, второй счёт не создаётся', async () => {
  const again = await call('POST', `/orders/${exportOrder}/invoice`, inv);
  assert.equal(again.body.status, 'already_recorded');
  const other = await call('POST', `/orders/${exportOrder}/invoice`, { ...inv, guid: 'inv-guid-9999' });
  assert.equal(other.status, 409);
  assert.equal(other.body.error.code, 'order_already_invoiced');
  const [c] = await sql`select count(*)::int n from documents where kind = 'invoice'`;
  assert.equal(c.n, 1);
});

await step('заказ со счётом больше не отдаётся в pending', async () => {
  const r = await call('GET', '/orders/pending');
  assert.ok(!r.body.orders.some((x) => x.order_id === exportOrder));
});

await step('частичная оплата → «оплачен частично»', async () => {
  const r = await post('/payments', [
    { guid: 'pay-0001', date: '2026-10-30', contract_guid: g.ctExp, invoice_guid: inv.guid, amount: 1500, currency: 'USD', purpose: 'Предоплата по счёту 000245' },
  ]);
  assert.deepEqual(r.body.accepted, ['pay-0001']);
  const [o] = await sql`select status, payment_status, paid_amount from orders where number = ${exportOrder}`;
  assert.equal(o.status, 'invoiced');
  assert.equal(o.payment_status, 'partial');
  assert.equal(Number(o.paid_amount), 1500);
});

await step('оплата в чужой валюте отклонена', async () => {
  const r = await post('/payments', [
    { guid: 'pay-bad', date: '2026-10-30', contract_guid: g.ctExp, amount: 100, currency: 'KZT' },
  ]);
  assert.equal(r.body.rejected[0].code, 'currency_mismatch');
});

await step('отгрузка с неизвестным товаром отклонена целиком', async () => {
  const r = await post('/shipments', [
    { guid: 'shp-bad', number: '000999', date: '2026-11-01', contract_guid: g.ctExp, invoice_guid: inv.guid,
      amount: 10, currency: 'USD', lines: [{ product_guid: 'pr-missing', qty: 1, price: 10, amount: 10 }] },
  ]);
  assert.equal(r.body.rejected[0].code, 'product_not_found');
  const [c] = await sql`select count(*)::int n from documents where guid_1c = 'shp-bad'`;
  assert.equal(c.n, 0);
});

await step('отгрузка с накладной и ТТН → «Отгружен»', async () => {
  const r = await post('/shipments', [
    { guid: 'shp-0001', number: '000311', date: '2026-11-02', contract_guid: g.ctExp, invoice_guid: inv.guid,
      amount: 2970, currency: 'USD', pdf_base64: PDF, ttn_number: 'ТТН-311', ttn_pdf_base64: PDF,
      lines: [
        { product_guid: g.pWaf, qty: 120, price: 16.65, amount: 1998 },
        { product_guid: g.pCook, qty: 60, price: 16.2, amount: 972 },
      ] },
  ]);
  assert.deepEqual(r.body.accepted, ['shp-0001']);
  const [o] = await sql`select status from orders where number = ${exportOrder}`;
  assert.equal(o.status, 'shipped');
  const docs = await sql`select kind from documents where order_id = (select id from orders where number = ${exportOrder}) order by kind`;
  assert.deepEqual(docs.map((d) => d.kind), ['invoice', 'shipment', 'ttn']);
  const [l] = await sql`select count(*)::int n, sum(amount)::float s from shipment_lines`;
  assert.deepEqual([l.n, l.s], [2, 2970]);
});

await step('реализация по обмену → продажи дня в отчётах (валюта по курсу, без НДС для экспорта)', async () => {
  const rows = await sql`
    select sum(weight_kg)::float kg, sum(amount)::float amount, sum(amount_net)::float net, count(*)::int n, bool_and(by_day) d
    from sales_lines where source = 'exchange' and day = '2026-11-02'`;
  // Вес вафель при повторной выгрузке номенклатуры не пришёл: товар без веса в продажи не записывается.
  assert.deepEqual([rows[0].n, rows[0].kg, rows[0].d], [1, 288, true]);
  assert.ok(Math.abs(rows[0].amount - 972 * 495.3) < 0.01, `сумма ${rows[0].amount}`);
  assert.ok(Math.abs(rows[0].net - rows[0].amount) < 0.01);
});

await step('продажи дня: перенос даты и распроведение пересчитывают; день отчёта обмен не трогает', async () => {
  const ship = (date, deleted = false) => post('/shipments', [
    { guid: 'shp-day-1', number: '000501', date, contract_guid: g.ctKz, amount: 84000, currency: 'KZT', deleted,
      lines: deleted ? [] : [{ product_guid: g.pCook, qty: 10, price: 8400, amount: 84000 }] },
  ]);
  const day = async (d) => (await sql`
    select coalesce(sum(weight_kg), 0)::float kg, coalesce(sum(amount), 0)::float a, coalesce(sum(amount_net), 0)::float net
    from sales_lines where source = 'exchange' and day = ${d}`)[0];
  assert.deepEqual((await ship('2026-11-04')).body.accepted, ['shp-day-1']);
  let x = await day('2026-11-04');
  assert.deepEqual([x.kg, x.a], [48, 84000]);
  assert.ok(Math.abs(x.net - 84000 / 1.16) < 0.01, `без НДС ${x.net}`);
  await ship('2026-11-05');
  assert.equal((await day('2026-11-04')).kg, 0);
  assert.equal((await day('2026-11-05')).kg, 48);
  await ship('2026-11-05', true);
  assert.equal((await day('2026-11-05')).kg, 0);
  // День закрыт загруженным отчётом 1С (ручной шлюз): реализация по обмену его не меняет.
  const [{ id: t }] = await sql`select id from tenants limit 1`;
  await sql`insert into sales_report_days (tenant_id, day) values (${t}, '2026-11-06')`;
  await ship('2026-11-06');
  assert.equal((await day('2026-11-06')).kg, 0);
  await ship('2026-11-06', true);
});

await step('доплата → заказ «Закрыт»', async () => {
  await post('/payments', [
    { guid: 'pay-0002', date: '2026-11-05', contract_guid: g.ctExp, invoice_guid: inv.guid, amount: 1470, currency: 'USD' },
  ]);
  const [o] = await sql`select status, payment_status from orders where number = ${exportOrder}`;
  assert.deepEqual([o.status, o.payment_status], ['closed', 'paid']);
});

await step('сторно оплаты в 1С возвращает заказ в «Отгружен»', async () => {
  await post('/payments', [
    { guid: 'pay-0002', date: '2026-11-05', contract_guid: g.ctExp, invoice_guid: inv.guid, amount: 1470, currency: 'USD', deleted: true },
  ]);
  const [o] = await sql`select status, payment_status from orders where number = ${exportOrder}`;
  assert.deepEqual([o.status, o.payment_status], ['shipped', 'partial']);
});

await step('сальдо: старый снимок не перезаписывает новый', async () => {
  await post('/balances', [
    { contract_guid: g.ctExp, as_of: '2026-11-05T12:00:00+05:00', currency: 'USD', debt: 1470, advance: 0, overdue: 0, debt_kzt: 728091 },
  ]);
  await post('/balances', [
    { contract_guid: g.ctExp, as_of: '2026-11-04T12:00:00+05:00', currency: 'USD', debt: 9999, advance: 0 },
  ]);
  const [b] = await sql`select debt from balances b join contracts c on c.id = b.contract_id where c.guid_1c = ${g.ctExp}`;
  assert.equal(Number(b.debt), 1470);
});

await step('ЭСФ привязывается к заказу через счёт', async () => {
  const r = await post('/tax-documents', [
    { guid: 'esf-0001', kind: 'esf', number: 'KZ-ESF-2026-000777', date: '2026-11-02', status: 'Доставлен',
      contract_guid: g.ctExp, invoice_guid: inv.guid },
  ]);
  assert.deepEqual(r.body.accepted, ['esf:esf-0001']);
  const [d] = await sql`select o.number from documents d join orders o on o.id = d.order_id where d.guid_1c = 'esf-0001'`;
  assert.equal(d.number, exportOrder);
});

const kzOrder = await makeConfirmedOrder(g.ctKz, [
  { product: g.pCook, qty: 10, base: 8400, disc: 0, price: 8400, amount: 84000 },
]);

await step('ошибка 1С по заказу: заказ уходит из pending до повтора менеджером', async () => {
  const r = await call('POST', `/orders/${kzOrder}/error`, { code: 'price_mismatch', message: 'Цена C-400 в 1С 8600, на портале 8400' });
  assert.equal(r.status, 200);
  const p = await call('GET', '/orders/pending');
  assert.ok(!p.body.orders.some((x) => x.order_id === kzOrder));
  const [o] = await sql`select exchange_error_code, exchange_attempts from orders where number = ${kzOrder}`;
  assert.deepEqual([o.exchange_error_code, o.exchange_attempts], ['price_mismatch', 1]);
});

await step('счёт в валюте, отличной от заказа, отклонён', async () => {
  await sql`update orders set exchange_error_code = null where number = ${kzOrder}`; // менеджер нажал «Повторить»
  const r = await call('POST', `/orders/${kzOrder}/invoice`, { guid: 'inv-guid-0002', number: '000246', date: '2026-10-29', amount: 84000, currency: 'USD' });
  assert.equal(r.status, 422);
  assert.equal(r.body.error.code, 'currency_mismatch');
});

await step('несуществующий заказ → 404', async () => {
  const r = await call('POST', '/orders/P-0000-000000/invoice', { ...inv, guid: 'x' });
  assert.equal(r.status, 404);
});

// ───────── Новые клиенты портала → 1С ─────────
const [tenant] = await sql`select id from tenants order by created_at limit 1`;
async function portalCp(name, { client = false, bin = null } = {}) {
  const [cp] = await sql`
    insert into counterparties (tenant_id, name, source, client_since)
    values (${tenant.id}, ${name}, 'portal', ${client ? new Date() : null}) returning id`;
  if (bin) await sql`insert into counterparty_profiles (counterparty_id, tenant_id, bin, legal_name) values (${cp.id}, ${tenant.id}, ${bin}, ${'ТОО «' + name + '»'})`;
  return cp.id;
}
const candidate = await portalCp('Кандидат без договора');
const newClient = await portalCp('Новый клиент портала', { client: true, bin: '990011223344' });

await step('новые клиенты: кандидат не отдаётся, клиент после договора — отдаётся с реквизитами', async () => {
  const r = await call('GET', '/counterparties/pending');
  assert.equal(r.status, 200);
  const ids = r.body.counterparties.map((c) => c.portal_id);
  assert.ok(!ids.includes(candidate));
  const c = r.body.counterparties.find((x) => x.portal_id === newClient);
  assert.ok(c, 'нет нового клиента в pending');
  assert.equal(c.bin, '990011223344');
  assert.equal(c.legal_name, 'ТОО «Новый клиент портала»');
});

await step('кандидату нельзя присвоить GUID 1С', async () => {
  const r = await call('POST', `/counterparties/${candidate}/created`, { guid: 'cp-cand' });
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, 'not_a_client');
});

await step('created: GUID занят другим контрагентом → 409', async () => {
  const r = await call('POST', `/counterparties/${newClient}/created`, { guid: g.cpKz });
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, 'guid_taken');
});

await step('created: GUID записан, повтор безопасен, из pending ушёл', async () => {
  const a = await call('POST', `/counterparties/${newClient}/created`, { guid: 'cp-portal-0001' });
  assert.equal(a.status, 200);
  assert.equal(a.body.status, 'linked');
  const b = await call('POST', `/counterparties/${newClient}/created`, { guid: 'cp-portal-0001' });
  assert.equal(b.body.status, 'already_linked');
  const c = await call('POST', `/counterparties/${newClient}/created`, { guid: 'cp-other' });
  assert.equal(c.status, 409);
  const p = await call('GET', '/counterparties/pending');
  assert.ok(!p.body.counterparties.some((x) => x.portal_id === newClient));
  // Дальше это обычный контрагент 1С: пакет справочника обновляет ту же запись, договор привязывается.
  const u = await post('/counterparties', [{ guid: 'cp-portal-0001', name: 'ТОО «Новый клиент» (1С)', bin: '990011223344' }]);
  assert.deepEqual(u.body.accepted, ['cp-portal-0001']);
  const rows = await sql`select id, name from counterparties where guid_1c = 'cp-portal-0001'`;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, newClient);
});

await step('error: клиент уходит из pending до повтора; неизвестный id → 404', async () => {
  const id = await portalCp('Клиент с ошибкой 1С', { client: true });
  const r = await call('POST', `/counterparties/${id}/error`, { code: 'bin_invalid', message: 'БИН не прошёл проверку' });
  assert.equal(r.status, 200);
  const p = await call('GET', '/counterparties/pending');
  assert.ok(!p.body.counterparties.some((x) => x.portal_id === id));
  const [cp] = await sql`select onec_error from counterparties where id = ${id}`;
  assert.match(cp.onec_error, /bin_invalid/);
  const nf = await call('POST', '/counterparties/00000000-0000-0000-0000-000000000000/error', { code: 'x', message: 'y' });
  assert.equal(nf.status, 404);
});

await step('справочник 1С связывает клиента портала по БИН, а не дублирует', async () => {
  const id = await portalCp('Клиент, заведённый в 1С вручную', { client: true, bin: '770000000077' });
  const r = await post('/counterparties', [{ guid: 'cp-manual-0077', name: 'ТОО «Вручную»', bin: '770000000077' }]);
  assert.deepEqual(r.body.accepted, ['cp-manual-0077']);
  const rows = await sql`select id from counterparties where guid_1c = 'cp-manual-0077'`;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, id);
});

await step('журнал обмена фиксирует ошибки', async () => {
  const rows = await sql`select error_code from exchange_log where result = 'error'`;
  const codes = new Set(rows.map((r) => r.error_code));
  for (const c of ['validation_error', 'counterparty_not_found', 'product_not_found', 'currency_mismatch', 'order_already_invoiced', 'price_mismatch', 'guid_taken', 'bin_invalid']) {
    assert.ok(codes.has(c), `нет ${c} в журнале`);
  }
});

console.log(`\nПройдено: ${passed}`);
await sql.end();
