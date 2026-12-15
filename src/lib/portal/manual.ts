// Ручной обмен с 1С: пока 1С не подключена, менеджер фабрики сам вносит на портал то, что обычно приходит из 1С
// (счёт к заказу, реализацию, оплату, сальдо), и выгружает заказы для ввода в 1С.
// Записи проходят через ту же логику, что и обмен (src/lib/onec/*): статусы заказа, оплата, документы клиента
// считаются одинаково. GUID у ручных записей — «manual:<uuid>», у договоров и типов цен портала — «portal:…».
import type { Sql, Tx } from '../db';
import { FileError, savePdf } from '../files';
import { recordInvoice } from '../onec/orders';
import { upsertBalance, upsertPayment, upsertShipment } from '../onec/documents';
import { ExchangeError } from '../onec/http';
import { todayKz } from '../money';
import { channelPrice, loadChannels, type Channel } from './pricing';
import { PortalError } from './orders';

type Actor = { user_id: string; tenant_id: string; full_name: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f-]{36}$/i;
const CURRENCY_RE = /^[A-Z]{3}$/;

export const manualGuid = () => `manual:${crypto.randomUUID()}`;

/** 1С за последние 30 дней ни разу не обращалась к порталу — значит, обмен ведётся вручную. */
export async function exchangeConnected(sql: Sql, tenantId: string): Promise<boolean> {
  const [r] = await sql`
    select exists (select 1 from exchange_log where tenant_id = ${tenantId} and created_at > now() - interval '30 days') as on`;
  return Boolean(r.on);
}

// ───────── Разбор полей формы ─────────

function text(form: FormData, key: string, max = 100): string {
  return String(form.get(key) ?? '').trim().slice(0, max);
}

function required(form: FormData, key: string, label: string, max = 100): string {
  const v = text(form, key, max);
  if (!v) throw new PortalError(`Укажите ${label}`);
  return v;
}

function dateField(form: FormData, key: string, label: string): string {
  const v = text(form, key, 10);
  if (!DATE_RE.test(v)) throw new PortalError(`Укажите ${label}`);
  return v;
}

/** Сумма из поля: пробелы и запятая допускаются («1 250 000,50»). */
export function parseAmount(raw: string, label: string, opts: { allowZero?: boolean; optional?: boolean } = {}): number | null {
  const s = raw.replace(/[\s ]/g, '').replace(',', '.');
  if (!s) {
    if (opts.optional) return null;
    throw new PortalError(`Укажите ${label}`);
  }
  if (!/^\d+(\.\d{1,2})?$/.test(s)) throw new PortalError(`${label[0].toUpperCase()}${label.slice(1)}: число, не больше двух знаков после запятой`);
  const n = Number(s);
  if (!opts.allowZero && n <= 0) throw new PortalError(`${label[0].toUpperCase()}${label.slice(1)} должна быть больше нуля`);
  return n;
}

function amountField(form: FormData, key: string, label: string, opts: { allowZero?: boolean; optional?: boolean } = {}) {
  return parseAmount(text(form, key, 30), label, opts);
}

/** PDF из формы (по желанию): тот же контроль, что и у PDF из 1С — только PDF, до 3 МБ. */
async function pdfField(tx: Tx, tenantId: string, form: FormData, key: string, name: string): Promise<string | null> {
  const f = form.get(key);
  if (!(f instanceof File) || f.size === 0) return null;
  const base64 = Buffer.from(await f.arrayBuffer()).toString('base64');
  try {
    return await savePdf(tx, tenantId, name, base64);
  } catch (e) {
    if (e instanceof FileError) throw new PortalError(e.message);
    throw e;
  }
}

/** Ошибки логики обмена показываем менеджеру как обычные ошибки формы. */
async function asPortal<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof ExchangeError) throw new PortalError(e.message);
    throw e;
  }
}

async function note(tx: Tx, orderId: string, status: string, user: Actor, comment: string) {
  await tx`
    insert into order_status_history (order_id, status, actor, comment)
    values (${orderId}, ${status}, ${`manager:${user.user_id}`}, ${`${comment} — внесено вручную (${user.full_name})`})`;
}

async function orderByNumber(tx: Tx, tenantId: string, number: string) {
  const [o] = await tx`
    select o.id, o.number, o.status, o.currency, o.total, o.invoice_guid_1c, o.invoice_amount, o.paid_amount,
           o.contract_id, ct.guid_1c as contract_guid
    from orders o join contracts ct on ct.id = o.contract_id
    where o.tenant_id = ${tenantId} and o.number = ${number}`;
  if (!o) throw new PortalError(`Заказ ${number} не найден`);
  return o;
}

// ───────── Заказ → счёт ─────────

/** Счёт на оплату, выставленный в 1С по заказу: заказ переходит в «Счёт выставлен», клиент видит счёт. */
export async function manualInvoice(sql: Sql, user: Actor, form: FormData) {
  const number = required(form, 'number', 'номер заказа', 50);
  const invNumber = required(form, 'invoice_number', 'номер счёта из 1С', 50);
  const date = dateField(form, 'invoice_date', 'дату счёта');
  const amount = amountField(form, 'amount', 'сумму счёта')!;
  await sql.begin(async (tx) => {
    const o = await orderByNumber(tx, user.tenant_id, number);
    const guid = manualGuid();
    const fileId = await pdfField(tx, user.tenant_id, form, 'pdf', `Счёт ${invNumber}.pdf`);
    await asPortal(() => recordInvoice(tx, user.tenant_id, number, { guid, number: invNumber, date, amount, currency: o.currency }));
    if (fileId) await tx`update documents set file_id = ${fileId} where tenant_id = ${user.tenant_id} and kind = 'invoice' and guid_1c = ${guid}`;
    await note(tx, o.id, 'invoiced', user, `Счёт № ${invNumber}`);
  });
}

// ───────── Счёт → отгрузка ─────────

/** Реализация (накладная З-2) по заказу: строки берутся из заказа, сумма — из счёта. */
export async function manualShipment(sql: Sql, user: Actor, form: FormData) {
  const number = required(form, 'number', 'номер заказа', 50);
  const docNumber = required(form, 'doc_number', 'номер накладной из 1С', 50);
  const date = dateField(form, 'doc_date', 'дату накладной');
  const ttn = text(form, 'ttn_number', 50) || null;
  await sql.begin(async (tx) => {
    const o = await orderByNumber(tx, user.tenant_id, number);
    if (!o.invoice_guid_1c) throw new PortalError(`По заказу ${number} ещё нет счёта — сначала внесите счёт`);
    const lines = await tx`
      select p.guid_1c as product_guid, l.qty, l.price, l.amount
      from order_lines l join products p on p.id = l.product_id
      where l.order_id = ${o.id} order by l.line_no`;
    if (lines.length === 0) throw new PortalError(`В заказе ${number} нет строк`);
    if (lines.some((l) => !l.product_guid)) throw new PortalError(`У товара в заказе ${number} нет кода 1С — отгрузку внести нельзя`);
    const guid = manualGuid();
    const fileId = await pdfField(tx, user.tenant_id, form, 'pdf', `Накладная ${docNumber}.pdf`);
    const ttnFileId = await pdfField(tx, user.tenant_id, form, 'ttn_pdf', `ТТН ${ttn ?? docNumber}.pdf`);
    await asPortal(() => upsertShipment(tx, user.tenant_id, {
      guid, number: docNumber, date, contract_guid: o.contract_guid, invoice_guid: o.invoice_guid_1c,
      amount: Number(o.invoice_amount ?? o.total), currency: o.currency, deleted: false,
      lines: lines.map((l) => ({ product_guid: l.product_guid, qty: Number(l.qty), price: Number(l.price), amount: Number(l.amount) })),
      ttn_number: ttn ?? (ttnFileId ? docNumber : null),
    }));
    if (fileId) await tx`update documents set file_id = ${fileId} where tenant_id = ${user.tenant_id} and kind = 'shipment' and guid_1c = ${guid}`;
    if (ttnFileId) await tx`update documents set file_id = ${ttnFileId} where tenant_id = ${user.tenant_id} and kind = 'ttn' and guid_1c = ${guid}`;
    await note(tx, o.id, 'shipped', user, `Накладная № ${docNumber}${ttn ? `, ТТН № ${ttn}` : ''}`);
  });
}

// ───────── Оплата ─────────

/** Оплата по договору: с заказом (по его счёту) — меняет статус оплаты заказа; без заказа — аванс или погашение долга. */
export async function manualPayment(sql: Sql, user: Actor, form: FormData) {
  const contractId = text(form, 'contract_id', 36);
  const orderNumber = text(form, 'number', 50);
  const date = dateField(form, 'pay_date', 'дату оплаты');
  const amount = amountField(form, 'amount', 'сумму оплаты')!;
  const purpose = text(form, 'purpose', 500) || null;
  await sql.begin(async (tx) => {
    let contractGuid: string;
    let currency: string;
    let invoiceGuid: string | null = null;
    let orderId: string | null = null;
    if (orderNumber) {
      const o = await orderByNumber(tx, user.tenant_id, orderNumber);
      if (!o.invoice_guid_1c) throw new PortalError(`По заказу ${orderNumber} ещё нет счёта — оплату к нему не привязать`);
      contractGuid = o.contract_guid; currency = o.currency; invoiceGuid = o.invoice_guid_1c; orderId = o.id;
    } else {
      if (!UUID_RE.test(contractId)) throw new PortalError('Выберите договор');
      const [c] = await tx`select guid_1c, currency from contracts where id = ${contractId} and tenant_id = ${user.tenant_id}`;
      if (!c) throw new PortalError('Договор не найден');
      contractGuid = c.guid_1c; currency = c.currency;
    }
    await asPortal(() => upsertPayment(tx, user.tenant_id, {
      guid: manualGuid(), date, contract_guid: contractGuid, invoice_guid: invoiceGuid, amount, currency,
      purpose: purpose ?? `Внесено вручную: ${user.full_name}`, deleted: false,
    }));
    if (orderId) {
      const [o] = await tx`select status from orders where id = ${orderId}`;
      await note(tx, orderId, o.status, user, `Оплата ${amount.toLocaleString('ru-RU')} ${currency} от ${date}`);
    }
  });
}

/** Ошибочно внесённую вручную оплату можно удалить (только ручную: оплаты из 1С меняет сама 1С). */
export async function deleteManualPayment(sql: Sql, user: Actor, form: FormData) {
  const id = text(form, 'payment_id', 36);
  if (!UUID_RE.test(id)) throw new PortalError('Оплата не найдена');
  await sql.begin(async (tx) => {
    const [p] = await tx`
      select p.guid_1c, p.pay_date, p.amount, p.currency, p.invoice_guid_1c, p.purpose, ct.guid_1c as contract_guid
      from payments p join contracts ct on ct.id = p.contract_id
      where p.id = ${id} and p.tenant_id = ${user.tenant_id} and not p.deleted`;
    if (!p) throw new PortalError('Оплата не найдена');
    if (!String(p.guid_1c).startsWith('manual:')) throw new PortalError('Эта оплата пришла из 1С — удалить её можно только в 1С');
    await upsertPayment(tx, user.tenant_id, {
      guid: p.guid_1c, date: isoOf(p.pay_date), contract_guid: p.contract_guid, invoice_guid: p.invoice_guid_1c,
      amount: Number(p.amount), currency: p.currency, purpose: p.purpose, deleted: true,
    });
  });
}

function isoOf(d: Date | string): string {
  return typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10);
}

// ───────── Сальдо ─────────

/** Сальдо по договору из 1С (оборотно-сальдовая ведомость или акт сверки) на дату. */
export async function manualBalance(sql: Sql, user: Actor, form: FormData) {
  const contractId = text(form, 'contract_id', 36);
  if (!UUID_RE.test(contractId)) throw new PortalError('Выберите договор');
  const date = dateField(form, 'as_of', 'дату сальдо');
  if (date > todayKz()) throw new PortalError('Дата сальдо не может быть в будущем');
  const debt = amountField(form, 'debt', 'долг клиента', { allowZero: true, optional: true }) ?? 0;
  const advance = amountField(form, 'advance', 'аванс клиента', { allowZero: true, optional: true }) ?? 0;
  const overdue = amountField(form, 'overdue', 'просрочку', { allowZero: true, optional: true }) ?? 0;
  if (debt > 0 && advance > 0) throw new PortalError('Укажите либо долг, либо аванс — сальдо по договору одно');
  if (overdue > debt + 0.005) throw new PortalError('Просрочка не может быть больше долга');
  await sql.begin(async (tx) => {
    const [c] = await tx`select guid_1c, currency from contracts where id = ${contractId} and tenant_id = ${user.tenant_id}`;
    if (!c) throw new PortalError('Договор не найден');
    // Конец дня по Казахстану: снимок на дату перекрывает более ранние.
    await asPortal(() => upsertBalance(tx, user.tenant_id, {
      contract_guid: c.guid_1c, as_of: `${date}T23:59:00+05:00`, currency: c.currency, debt, advance, overdue,
    }));
  });
}

// ───────── Подключение клиента: цены и договор ─────────

export const channelPriceTypeGuid = (code: string) => `portal:channel:${code}`;

/**
 * Цены канала → тип цен портала «Портал: К1 …» (валюта KZT). В каталог идёт цена в накладной канала
 * (если в канале нет скидки в накладной — цена прайса). Товары берутся только связанные с номенклатурой
 * («Товары → Сверка с отчётом 1С»); товары, которых больше нет в ассортименте, из типа цен портала убираются.
 * Публикация на дату: цены с этой даты; повтор на ту же дату перезаписывает.
 */
export async function publishChannelPrices(sql: Sql, user: Actor, form: FormData): Promise<{ name: string; count: number; missing: number }> {
  const channelId = text(form, 'channel_id', 36);
  if (!UUID_RE.test(channelId)) throw new PortalError('Выберите канал');
  const from = dateField(form, 'valid_from', 'дату, с которой действуют цены');
  const channels = await loadChannels(sql, user.tenant_id, false);
  const ch = channels.find((c) => c.id === channelId);
  if (!ch) throw new PortalError('Канал не найден');
  return publishChannel(sql, user, ch, from);
}

/**
 * После изменения ассортимента (связи с отчётом 1С) — привести уже опубликованные каналы к ассортименту:
 * новым товарам — цена канала с сегодняшнего дня, убранные — из каталога. Цены прежних позиций не трогаются
 * (их меняет только «Опубликовать цены»). Возвращает число каналов.
 */
export async function republishPortalCatalogs(sql: Sql, user: Actor): Promise<number> {
  const channels = await loadChannels(sql, user.tenant_id, false);
  const types = await sql`select guid_1c from price_types where tenant_id = ${user.tenant_id} and guid_1c like 'portal:channel:%'`;
  const published = new Set(types.map((t) => t.guid_1c as string));
  let n = 0;
  for (const ch of channels) {
    if (!published.has(channelPriceTypeGuid(ch.code))) continue;
    try { await publishChannel(sql, user, ch, todayKz(), true); n++; } catch (e) { if (!(e instanceof PortalError)) throw e; }
  }
  return n;
}

async function publishChannel(sql: Sql, user: Actor, ch: Channel, from: string, assortmentOnly = false) {
  const items = await sql`
    select i.product_id, b.price as base
    from price_items i
    join lateral (select price from base_prices where item_id = i.id and valid_from <= ${from}
                  order by valid_from desc limit 1) b on true
    where i.tenant_id = ${user.tenant_id} and i.active and i.product_id is not null`;
  const [{ n: missing }] = await sql`
    select count(*)::int as n from price_items where tenant_id = ${user.tenant_id} and active and product_id is null`;
  if (items.length === 0) throw new PortalError('Нет позиций прайса с базовой ценой на эту дату, связанных с товарами 1С');

  const name = `Портал: ${ch.code} ${ch.name}`.slice(0, 200);
  await sql.begin(async (tx) => {
    const [pt] = await tx`
      insert into price_types (tenant_id, guid_1c, name, currency)
      values (${user.tenant_id}, ${channelPriceTypeGuid(ch.code)}, ${name}, 'KZT')
      on conflict (tenant_id, guid_1c) do update set name = excluded.name, updated_at = now()
      returning id`;
    const had = new Set(assortmentOnly
      ? (await tx`select distinct product_id from prices where tenant_id = ${user.tenant_id} and price_type_id = ${pt.id}`).map((r) => r.product_id as string)
      : []);
    let added = 0;
    for (const it of items) {
      if (had.has(it.product_id)) continue;
      added++;
      const p = channelPrice(Number(it.base), ch.items, ch.round_to);
      const price = p.invoice ?? p.list;
      await tx`
        insert into prices (tenant_id, price_type_id, product_id, price, valid_from)
        values (${user.tenant_id}, ${pt.id}, ${it.product_id}, ${price}, ${from})
        on conflict (tenant_id, price_type_id, product_id, valid_from) do update set price = excluded.price`;
    }
    // Каталог = ассортимент прайса, связанный с отчётом 1С: товары, которых в нём больше нет, убираем из типа цен портала.
    const keep = assortmentOnly
      ? (await tx`select product_id from price_items where tenant_id = ${user.tenant_id} and active and product_id is not null`).map((r) => r.product_id as string)
      : items.map((it) => it.product_id as string);
    const removed = await tx`
      delete from prices where tenant_id = ${user.tenant_id} and price_type_id = ${pt.id} and product_id not in ${tx(keep)}
      returning product_id`;
    if (assortmentOnly) {
      const gone = new Set(removed.map((r) => r.product_id as string)).size;
      if (added || gone) {
        await tx`
          insert into pricing_log (tenant_id, kind, channel_id, summary, valid_from, actor)
          values (${user.tenant_id}, 'channel', ${ch.id}, ${`Ассортимент каталога ${ch.code} приведён к отчёту 1С: добавлено ${added}, убрано ${gone}`}, ${from}, ${user.user_id})`;
      }
      return;
    }
    await tx`
      insert into pricing_log (tenant_id, kind, channel_id, summary, valid_from, actor)
      values (${user.tenant_id}, 'channel', ${ch.id}, ${`Цены канала ${ch.code} опубликованы в каталог портала (${items.length} поз.)`}, ${from}, ${user.user_id})`;
  });
  return { name, count: items.length, missing };
}

/** Договор, заведённый на портале, пока договоры не приходят из 1С: по нему клиент видит каталог, заказы и сальдо. */
export async function createPortalContract(sql: Sql, user: Actor, form: FormData): Promise<string> {
  const counterpartyId = text(form, 'counterparty_id', 36);
  if (!UUID_RE.test(counterpartyId)) throw new PortalError('Выберите контрагента');
  const number = required(form, 'number', 'номер договора', 100);
  const date = text(form, 'contract_date', 10) || null;
  if (date && !DATE_RE.test(date)) throw new PortalError('Дата договора указана с ошибкой');
  const currency = text(form, 'currency', 3).toUpperCase() || 'KZT';
  if (!CURRENCY_RE.test(currency)) throw new PortalError('Валюта — код из трёх букв: KZT, USD, RUB, CNY');
  const priceTypeId = text(form, 'price_type_id', 36);
  if (!UUID_RE.test(priceTypeId)) throw new PortalError('Выберите тип цен — без него каталог пустой');
  const delayRaw = text(form, 'payment_delay_days', 5) || '0';
  if (!/^\d{1,4}$/.test(delayRaw)) throw new PortalError('Отсрочка — целое число дней');
  const limit = amountField(form, 'credit_limit', 'кредитный лимит', { allowZero: true, optional: true });

  const [cp] = await sql`select id from counterparties where id = ${counterpartyId} and tenant_id = ${user.tenant_id} and not deleted`;
  if (!cp) throw new PortalError('Контрагент не найден');
  const [pt] = await sql`select currency from price_types where id = ${priceTypeId} and tenant_id = ${user.tenant_id}`;
  if (!pt) throw new PortalError('Тип цен не найден');
  if (pt.currency !== currency) throw new PortalError(`Тип цен в ${pt.currency}, а договор в ${currency} — валюты должны совпадать`);
  const [dup] = await sql`
    select 1 from contracts where tenant_id = ${user.tenant_id} and counterparty_id = ${counterpartyId} and number = ${number} and active`;
  if (dup) throw new PortalError(`У контрагента уже есть действующий договор № ${number}`);

  const [c] = await sql`
    insert into contracts (tenant_id, guid_1c, counterparty_id, number, contract_date, currency, price_type_id,
                           payment_delay_days, credit_limit, active, updated_by)
    values (${user.tenant_id}, ${`portal:${crypto.randomUUID()}`}, ${counterpartyId}, ${number}, ${date}, ${currency},
            ${priceTypeId}, ${Number(delayRaw)}, ${limit}, true, ${user.user_id})
    returning id`;
  return c.id as string;
}

/** Правка условий договора портала (тип цен, отсрочка, лимит) или его закрытие. Договоры из 1С меняет 1С. */
export async function updatePortalContract(sql: Sql, user: Actor, form: FormData) {
  const id = text(form, 'contract_id', 36);
  if (!UUID_RE.test(id)) throw new PortalError('Договор не найден');
  const [c] = await sql`select guid_1c, currency from contracts where id = ${id} and tenant_id = ${user.tenant_id}`;
  if (!c) throw new PortalError('Договор не найден');
  if (!String(c.guid_1c).startsWith('portal:')) throw new PortalError('Договор пришёл из 1С — меняйте его в 1С');
  if (form.get('close') === '1') {
    await sql`update contracts set active = false, updated_by = ${user.user_id}, updated_at = now() where id = ${id}`;
    return;
  }
  const priceTypeId = text(form, 'price_type_id', 36);
  if (!UUID_RE.test(priceTypeId)) throw new PortalError('Выберите тип цен');
  const [pt] = await sql`select currency from price_types where id = ${priceTypeId} and tenant_id = ${user.tenant_id}`;
  if (!pt || pt.currency !== c.currency) throw new PortalError(`Нужен тип цен в валюте договора ${c.currency}`);
  const delayRaw = text(form, 'payment_delay_days', 5) || '0';
  if (!/^\d{1,4}$/.test(delayRaw)) throw new PortalError('Отсрочка — целое число дней');
  const limit = amountField(form, 'credit_limit', 'кредитный лимит', { allowZero: true, optional: true });
  await sql`
    update contracts set price_type_id = ${priceTypeId}, payment_delay_days = ${Number(delayRaw)}, credit_limit = ${limit}, updated_by = ${user.user_id}, updated_at = now()
    where id = ${id}`;
}

// ───────── Выгрузка заказов для ввода в 1С ─────────

export const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  // Формулы Excel из данных не исполняются: значение, начинающееся с = + - @, экранируется.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[;"\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
export const decimal = (v: unknown) => (v === null || v === undefined ? '' : String(v).replace('.', ','));

/** Подтверждённые заказы без счёта — CSV для Excel (разделитель «;», UTF-8 с BOM): строка на позицию. */
export async function pendingOrdersCsv(sql: Sql, tenantId: string, number?: string): Promise<string> {
  const rows = await sql`
    select o.number, o.order_date, o.confirmed_at, o.ready_date, o.delivery_method, o.comment, o.currency, o.total,
           cp.name as counterparty, cp.bin, ct.number as contract,
           l.line_no, p.name as product, p.sku, p.unit, l.qty, l.base_price, l.discount_pct, l.price, l.amount,
           a.number as agreement
    from orders o
    join counterparties cp on cp.id = o.counterparty_id
    join contracts ct on ct.id = o.contract_id
    join order_lines l on l.order_id = o.id
    join products p on p.id = l.product_id
    left join agreements a on a.id = l.agreement_id
    where o.tenant_id = ${tenantId} and o.status = 'confirmed' and o.invoice_guid_1c is null
      ${number ? sql`and o.number = ${number}` : sql``}
    order by o.confirmed_at nulls last, o.number, l.line_no`;
  const head = ['Заказ', 'Дата заказа', 'Контрагент', 'БИН', 'Договор', 'Валюта', '№', 'Номенклатура (как в 1С)', 'Артикул',
    'Ед.', 'Количество', 'Цена по прайсу', 'Скидка %', 'Цена', 'Сумма', 'Соглашение', 'Сумма заказа', 'Готовность',
    'Получение', 'Комментарий'];
  const lines = rows.map((r) => [
    r.number, isoOf(r.order_date), r.counterparty, r.bin, r.contract, r.currency, r.line_no, r.product, r.sku, r.unit,
    decimal(r.qty), decimal(r.base_price), decimal(r.discount_pct), decimal(r.price), decimal(r.amount), r.agreement,
    decimal(r.total), r.ready_date ? isoOf(r.ready_date) : '', r.delivery_method === 'pickup' ? 'самовывоз' : 'доставка', r.comment,
  ].map(csvCell).join(';'));
  return '﻿' + [head.join(';'), ...lines].join('\r\n') + '\r\n';
}
