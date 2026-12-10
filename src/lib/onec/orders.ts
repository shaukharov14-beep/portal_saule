import { z } from 'zod';
import type { Sql, Tx } from '../db';
import { savePdf } from '../files';
import { currency, ExchangeError, guid, isoDate, money, pdfBase64 } from './http';

const PENDING_LIMIT = 100;

/** Подтверждённые заказы без счёта и без ошибки обмена — их 1С превращает в «Счёт на оплату». */
export async function pendingOrders(sql: Sql, tenantId: string) {
  const orders = await sql`
    select o.id, o.number, o.order_date, o.currency, o.total, o.comment,
           cp.guid_1c as counterparty_guid, ct.guid_1c as contract_guid,
           mgr.guid_1c as manager_guid
    from orders o
    join counterparties cp on cp.id = o.counterparty_id
    join contracts ct on ct.id = o.contract_id
    left join profiles mgr on mgr.user_id = o.confirmed_by
    where o.tenant_id = ${tenantId} and o.status = 'confirmed'
      and o.invoice_guid_1c is null and o.exchange_error_code is null
    order by o.confirmed_at nulls last, o.created_at
    limit ${PENDING_LIMIT}`;
  if (orders.length === 0) return [];

  const lines = await sql`
    select l.order_id, l.line_no, p.guid_1c as product_guid, l.qty, l.base_price, l.discount_pct,
           l.price, l.amount, a.number as agreement_number
    from order_lines l
    join products p on p.id = l.product_id
    left join agreements a on a.id = l.agreement_id
    where l.order_id in ${sql(orders.map((o) => o.id))}
    order by l.order_id, l.line_no`;

  return orders.map((o) => {
    const own = lines.filter((l) => l.order_id === o.id);
    const agreements = [...new Set(own.map((l) => l.agreement_number).filter(Boolean))];
    return {
      order_id: o.number,
      order_date: toIsoDate(o.order_date),
      counterparty_guid: o.counterparty_guid,
      contract_guid: o.contract_guid,
      currency: o.currency,
      manager_guid: o.manager_guid ?? null,
      agreement_ids: agreements,
      comment: o.comment ?? null,
      total: Number(o.total),
      lines: own.map((l) => ({
        line: l.line_no,
        product_guid: l.product_guid,
        qty: Number(l.qty),
        base_price: Number(l.base_price),
        discount_pct: Number(l.discount_pct),
        price: Number(l.price),
        amount: Number(l.amount),
        agreement_id: l.agreement_number ?? null,
      })),
    };
  });
}

function toIsoDate(d: Date | string): string {
  return typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10);
}

async function lockOrder(tx: Tx, tenantId: string, number: string) {
  const rows = await tx`
    select id, status, currency, total, invoice_guid_1c from orders
    where tenant_id = ${tenantId} and number = ${number}
    for update`;
  if (rows.length === 0) throw new ExchangeError('order_not_found', `Заказ ${number} не найден`, 404);
  return rows[0] as { id: string; status: string; currency: string; total: string; invoice_guid_1c: string | null };
}

// ───────── Счёт создан в 1С ─────────

export const invoiceSchema = z.object({
  guid,
  number: z.string().trim().min(1).max(50),
  date: isoDate,
  amount: money.min(0),
  currency,
  pdf_base64: pdfBase64,
});
export type InvoiceIn = z.infer<typeof invoiceSchema>;

export async function recordInvoice(tx: Tx, tenantId: string, orderNumber: string, inv: InvoiceIn) {
  const order = await lockOrder(tx, tenantId, orderNumber);

  if (order.invoice_guid_1c === inv.guid) return { status: 'already_recorded' as const };
  if (order.invoice_guid_1c) {
    throw new ExchangeError(
      'order_already_invoiced',
      `По заказу ${orderNumber} уже записан другой счёт (GUID ${order.invoice_guid_1c}). Второй счёт не принят.`,
      409,
    );
  }
  if (order.status !== 'confirmed') {
    throw new ExchangeError(
      'order_not_confirmed',
      `Заказ ${orderNumber} в статусе «${order.status}», счёт можно записать только к подтверждённому заказу`,
      409,
    );
  }
  if (order.currency !== inv.currency) {
    throw new ExchangeError(
      'currency_mismatch',
      `Валюта счёта ${inv.currency} не совпадает с валютой заказа ${order.currency}`,
    );
  }
  const taken = await tx`select number from orders where tenant_id = ${tenantId} and invoice_guid_1c = ${inv.guid}`;
  if (taken.length > 0) {
    throw new ExchangeError('invoice_belongs_to_other_order', `Счёт ${inv.guid} уже привязан к заказу ${taken[0].number}`, 409);
  }

  const fileId = inv.pdf_base64 ? await savePdf(tx, tenantId, `Счёт ${inv.number}.pdf`, inv.pdf_base64) : null;

  await tx`
    update orders set status = 'invoiced', invoice_guid_1c = ${inv.guid}, invoice_number = ${inv.number},
      invoice_date = ${inv.date}, invoice_amount = ${inv.amount},
      exchange_error_code = null, exchange_error_message = null, updated_at = now()
    where id = ${order.id}`;

  await tx`
    insert into documents (tenant_id, kind, guid_1c, number, doc_date, order_id, counterparty_id, contract_id,
                           invoice_guid_1c, amount, currency, file_id)
    select ${tenantId}, 'invoice', ${inv.guid}, ${inv.number}, ${inv.date}, o.id, o.counterparty_id, o.contract_id,
           ${inv.guid}, ${inv.amount}, ${inv.currency}, ${fileId}
    from orders o where o.id = ${order.id}
    on conflict (tenant_id, kind, guid_1c) where guid_1c is not null do update set
      number = excluded.number, doc_date = excluded.doc_date, amount = excluded.amount,
      file_id = coalesce(excluded.file_id, documents.file_id), updated_at = now()`;

  const diff = Math.abs(Number(order.total) - inv.amount);
  const note = diff >= 0.01 ? `Сумма счёта ${inv.amount} отличается от суммы заказа ${order.total}` : null;
  await tx`
    insert into order_status_history (order_id, status, actor, comment)
    values (${order.id}, 'invoiced', '1c', ${[`Счёт № ${inv.number} от ${inv.date}`, note].filter(Boolean).join('. ')})`;

  // Оплата могла прийти раньше, чем счёт был записан на портале.
  await recomputeOrder(tx, order.id);
  return { status: 'recorded' as const };
}

// ───────── 1С не смогла создать счёт ─────────

export const orderErrorSchema = z.object({
  code: z.string().trim().min(1).max(64),
  message: z.string().trim().min(1).max(2000),
});
export type OrderErrorIn = z.infer<typeof orderErrorSchema>;

export async function recordOrderError(tx: Tx, tenantId: string, orderNumber: string, err: OrderErrorIn) {
  const order = await lockOrder(tx, tenantId, orderNumber);
  if (order.status !== 'confirmed' || order.invoice_guid_1c) {
    throw new ExchangeError('order_not_confirmed', `Заказ ${orderNumber} не ожидает счёта`, 409);
  }
  await tx`
    update orders set exchange_error_code = ${err.code}, exchange_error_message = ${err.message},
      exchange_attempts = exchange_attempts + 1, updated_at = now()
    where id = ${order.id}`;
  await tx`
    insert into order_status_history (order_id, status, actor, comment)
    values (${order.id}, 'confirmed', '1c', ${`Ошибка 1С [${err.code}]: ${err.message}`})`;
}

// ───────── Пересчёт статуса заказа по оплатам и отгрузкам ─────────

export async function recomputeOrder(tx: Tx, orderId: string) {
  const [o] = await tx`
    select id, status, payment_status, invoice_guid_1c, coalesce(invoice_amount, total) as due
    from orders where id = ${orderId} for update`;
  if (!o || !o.invoice_guid_1c || !['invoiced', 'shipped', 'closed'].includes(o.status)) return;

  const [p] = await tx`
    select coalesce(sum(amount), 0) as paid from payments
    where invoice_guid_1c = ${o.invoice_guid_1c} and deleted = false
      and tenant_id = (select tenant_id from orders where id = ${orderId})`;
  const [s] = await tx`
    select count(*)::int as n from documents
    where order_id = ${orderId} and kind = 'shipment' and deleted = false`;

  const paid = Number(p.paid);
  const due = Number(o.due);
  const paymentStatus = paid <= 0 ? 'unpaid' : paid + 0.005 >= due ? 'paid' : 'partial';
  const shipped = s.n > 0;
  const status = shipped ? (paymentStatus === 'paid' ? 'closed' : 'shipped') : 'invoiced';

  await tx`
    update orders set status = ${status}, payment_status = ${paymentStatus}, paid_amount = ${paid}, updated_at = now()
    where id = ${orderId}`;

  if (status !== o.status || paymentStatus !== o.payment_status) {
    const label = { unpaid: 'не оплачен', partial: 'оплачен частично', paid: 'оплачен' }[paymentStatus];
    await tx`
      insert into order_status_history (order_id, status, actor, comment)
      values (${orderId}, ${status}, '1c', ${`Оплата: ${label} (${paid} из ${due})`})`;
  }
}
