import { z } from 'zod';
import type { Tx } from '../db';
import { savePdf } from '../files';
import { currency, ExchangeError, guid, isoDate, money, optText, pdfBase64 } from './http';
import { rebuildExchangeSales } from '../portal/dailysales';
import { recomputeOrder } from './orders';
import { contractByGuid, idByGuid } from './resolve';

async function orderIdByInvoice(tx: Tx, tenantId: string, invoiceGuid: string | null | undefined) {
  if (!invoiceGuid) return null;
  const rows = await tx`select id from orders where tenant_id = ${tenantId} and invoice_guid_1c = ${invoiceGuid}`;
  return rows.length ? (rows[0].id as string) : null;
}

// ───────── Реализации (накладные) и ТТН ─────────

export const shipmentSchema = z.object({
  guid,
  number: z.string().trim().min(1).max(50),
  date: isoDate,
  contract_guid: guid,
  invoice_guid: guid.nullish(),
  amount: money,
  currency,
  deleted: z.boolean().default(false),
  lines: z
    .array(
      z.object({
        product_guid: guid,
        qty: z.number().positive(),
        price: money.min(0),
        amount: money,
      }),
    )
    .default([]),
  pdf_base64: pdfBase64,
  ttn_number: z.string().trim().max(50).nullish(),
  ttn_pdf_base64: pdfBase64,
});
export type ShipmentIn = z.infer<typeof shipmentSchema>;

export async function upsertShipment(tx: Tx, tenantId: string, s: ShipmentIn) {
  const contract = await contractByGuid(tx, tenantId, s.contract_guid);
  if (contract.currency !== s.currency) {
    throw new ExchangeError('currency_mismatch', `Валюта ${s.currency} не совпадает с валютой договора ${contract.currency}`);
  }
  if (!s.deleted && s.lines.length === 0) {
    throw new ExchangeError('lines_required', 'У проведённой реализации должны быть строки');
  }

  const productIds = new Map<string, string>();
  for (const l of s.lines) {
    if (!productIds.has(l.product_guid)) {
      productIds.set(l.product_guid, await idByGuid(tx, 'products', tenantId, l.product_guid));
    }
  }

  const orderId = await orderIdByInvoice(tx, tenantId, s.invoice_guid);
  const prev = await tx`
    select id, order_id, counterparty_id, doc_date::text as day from documents
    where tenant_id = ${tenantId} and kind = 'shipment' and guid_1c = ${s.guid}`;
  const prevOrderId = prev.length ? (prev[0].order_id as string | null) : null;

  const fileId = s.pdf_base64 ? await savePdf(tx, tenantId, `Накладная ${s.number}.pdf`, s.pdf_base64) : null;

  const [doc] = await tx`
    insert into documents (tenant_id, kind, guid_1c, number, doc_date, order_id, counterparty_id, contract_id,
                           invoice_guid_1c, amount, currency, file_id, deleted)
    values (${tenantId}, 'shipment', ${s.guid}, ${s.number}, ${s.date}, ${orderId}, ${contract.counterparty_id},
            ${contract.id}, ${s.invoice_guid ?? null}, ${s.amount}, ${s.currency}, ${fileId}, ${s.deleted})
    on conflict (tenant_id, kind, guid_1c) where guid_1c is not null do update set
      number = excluded.number, doc_date = excluded.doc_date, order_id = excluded.order_id,
      counterparty_id = excluded.counterparty_id, contract_id = excluded.contract_id,
      invoice_guid_1c = excluded.invoice_guid_1c, amount = excluded.amount, currency = excluded.currency,
      file_id = coalesce(excluded.file_id, documents.file_id), deleted = excluded.deleted, updated_at = now()
    returning id`;

  await tx`delete from shipment_lines where document_id = ${doc.id}`;
  if (!s.deleted) {
    for (const l of s.lines) {
      await tx`
        insert into shipment_lines (document_id, product_id, qty, price, amount)
        values (${doc.id}, ${productIds.get(l.product_guid)!}, ${l.qty}, ${l.price}, ${l.amount})`;
    }
  }

  // ТТН хранится отдельным документом с тем же GUID, что и реализация.
  if (s.ttn_number || s.ttn_pdf_base64 || s.deleted) {
    const ttnFileId = s.ttn_pdf_base64
      ? await savePdf(tx, tenantId, `ТТН ${s.ttn_number ?? s.number}.pdf`, s.ttn_pdf_base64)
      : null;
    await tx`
      insert into documents (tenant_id, kind, guid_1c, number, doc_date, order_id, counterparty_id, contract_id,
                             invoice_guid_1c, file_id, deleted)
      values (${tenantId}, 'ttn', ${s.guid}, ${s.ttn_number ?? s.number}, ${s.date}, ${orderId},
              ${contract.counterparty_id}, ${contract.id}, ${s.invoice_guid ?? null}, ${ttnFileId}, ${s.deleted})
      on conflict (tenant_id, kind, guid_1c) where guid_1c is not null do update set
        number = excluded.number, doc_date = excluded.doc_date, order_id = excluded.order_id,
        file_id = coalesce(excluded.file_id, documents.file_id), deleted = excluded.deleted, updated_at = now()`;
  }

  if (orderId) await recomputeOrder(tx, orderId);
  if (prevOrderId && prevOrderId !== orderId) await recomputeOrder(tx, prevOrderId);

  // Продажи по дням: день реализации (и прежний день, если дата или контрагент поменялись).
  const days = [{ cp: contract.counterparty_id as string, day: s.date }];
  if (prev.length && prev[0].counterparty_id) days.push({ cp: prev[0].counterparty_id as string, day: prev[0].day as string });
  await rebuildExchangeSales(tx, tenantId, days);
}

// ───────── Оплаты (банк и касса) ─────────

export const paymentSchema = z.object({
  guid,
  date: isoDate,
  contract_guid: guid,
  invoice_guid: guid.nullish(),
  amount: money,
  currency,
  purpose: optText,
  deleted: z.boolean().default(false),
});
export type PaymentIn = z.infer<typeof paymentSchema>;

export async function upsertPayment(tx: Tx, tenantId: string, p: PaymentIn) {
  const contract = await contractByGuid(tx, tenantId, p.contract_guid);
  if (contract.currency !== p.currency) {
    throw new ExchangeError('currency_mismatch', `Валюта ${p.currency} не совпадает с валютой договора ${contract.currency}`);
  }

  const prev = await tx`select invoice_guid_1c from payments where tenant_id = ${tenantId} and guid_1c = ${p.guid}`;
  const prevInvoice = prev.length ? (prev[0].invoice_guid_1c as string | null) : null;

  await tx`
    insert into payments (tenant_id, guid_1c, pay_date, counterparty_id, contract_id, invoice_guid_1c,
                          amount, currency, purpose, deleted)
    values (${tenantId}, ${p.guid}, ${p.date}, ${contract.counterparty_id}, ${contract.id}, ${p.invoice_guid ?? null},
            ${p.amount}, ${p.currency}, ${p.purpose ?? null}, ${p.deleted})
    on conflict (tenant_id, guid_1c) do update set
      pay_date = excluded.pay_date, counterparty_id = excluded.counterparty_id, contract_id = excluded.contract_id,
      invoice_guid_1c = excluded.invoice_guid_1c, amount = excluded.amount, currency = excluded.currency,
      purpose = excluded.purpose, deleted = excluded.deleted, updated_at = now()`;

  for (const inv of new Set([p.invoice_guid ?? null, prevInvoice])) {
    const orderId = await orderIdByInvoice(tx, tenantId, inv);
    if (orderId) await recomputeOrder(tx, orderId);
  }
}

// ───────── Сальдо по договорам ─────────

export const balanceSchema = z.object({
  contract_guid: guid,
  as_of: z.string().datetime({ offset: true }),
  currency,
  debt: money.min(0),
  advance: money.min(0),
  overdue: money.min(0).default(0),
  debt_kzt: money.min(0).nullish(),
  advance_kzt: money.min(0).nullish(),
  overdue_kzt: money.min(0).nullish(),
});
export type BalanceIn = z.infer<typeof balanceSchema>;

export async function upsertBalance(tx: Tx, tenantId: string, b: BalanceIn) {
  const contract = await contractByGuid(tx, tenantId, b.contract_guid);
  if (contract.currency !== b.currency) {
    throw new ExchangeError('currency_mismatch', `Валюта ${b.currency} не совпадает с валютой договора ${contract.currency}`);
  }
  // Снимок старее уже записанного не перезаписывает его (пакеты могут прийти не по порядку).
  await tx`
    insert into balances (tenant_id, contract_id, as_of, currency, debt, advance, overdue,
                          debt_kzt, advance_kzt, overdue_kzt)
    values (${tenantId}, ${contract.id}, ${b.as_of}, ${b.currency}, ${b.debt}, ${b.advance}, ${b.overdue},
            ${b.debt_kzt ?? null}, ${b.advance_kzt ?? null}, ${b.overdue_kzt ?? null})
    on conflict (tenant_id, contract_id) do update set
      as_of = excluded.as_of, currency = excluded.currency, debt = excluded.debt, advance = excluded.advance,
      overdue = excluded.overdue, debt_kzt = excluded.debt_kzt, advance_kzt = excluded.advance_kzt,
      overdue_kzt = excluded.overdue_kzt
    where balances.as_of <= excluded.as_of`;
}

// ───────── ЭСФ и СНТ ─────────

export const taxDocSchema = z.object({
  guid,
  kind: z.enum(['esf', 'snt']),
  number: z.string().trim().min(1).max(100),
  date: isoDate,
  status: z.string().trim().min(1).max(100),
  contract_guid: guid,
  invoice_guid: guid.nullish(),
  deleted: z.boolean().default(false),
});
export type TaxDocIn = z.infer<typeof taxDocSchema>;
export const taxDocKey = (d: TaxDocIn) => `${d.kind}:${d.guid}`;

export async function upsertTaxDoc(tx: Tx, tenantId: string, d: TaxDocIn) {
  const contract = await contractByGuid(tx, tenantId, d.contract_guid);
  const orderId = await orderIdByInvoice(tx, tenantId, d.invoice_guid);
  await tx`
    insert into documents (tenant_id, kind, guid_1c, number, doc_date, order_id, counterparty_id, contract_id,
                           invoice_guid_1c, status, deleted)
    values (${tenantId}, ${d.kind}, ${d.guid}, ${d.number}, ${d.date}, ${orderId}, ${contract.counterparty_id},
            ${contract.id}, ${d.invoice_guid ?? null}, ${d.status}, ${d.deleted})
    on conflict (tenant_id, kind, guid_1c) where guid_1c is not null do update set
      number = excluded.number, doc_date = excluded.doc_date, order_id = excluded.order_id,
      status = excluded.status, deleted = excluded.deleted, updated_at = now()`;
}
