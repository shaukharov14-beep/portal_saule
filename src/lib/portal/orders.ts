import type { Sql } from '../db';
import { actorOf, type User } from '../auth';
import { centsToString, fmtMoney, lineAmount, toCents, toMilli, todayKz } from '../money';
import { catalogFor } from './catalog';

export class PortalError extends Error {}

const OPEN_STATUSES = ['submitted', 'needs_approval', 'confirmed', 'invoiced'];

export async function loadClientContract(sql: Sql, user: User & { counterparty_id: string }, contractId: string) {
  const [c] = await sql`
    select id, number, currency, price_type_id, credit_limit, payment_delay_days
    from contracts
    where id = ${contractId} and tenant_id = ${user.tenant_id} and counterparty_id = ${user.counterparty_id} and active`;
  if (!c) throw new PortalError('Договор не найден или не действует');
  return c as { id: string; number: string; currency: string; price_type_id: string | null; credit_limit: string | null };
}

/** Корзина с актуальными ценами. Позиции, которые пропали из каталога (нет цены, товар выведен), отмечены отдельно. */
export async function cartWithPrices(sql: Sql, user: User & { counterparty_id: string }, contractId: string) {
  const contract = await loadClientContract(sql, user, contractId);
  const items = await sql`
    select ci.product_id, ci.qty, p.name, p.sku from cart_items ci
    join products p on p.id = ci.product_id
    where ci.user_id = ${user.user_id} and ci.contract_id = ${contractId}
    order by p.name`;
  const priced = await catalogFor(sql, user.tenant_id, contract, todayKz(), items.map((i) => i.product_id));
  const byId = new Map(priced.map((p) => [p.product_id, p]));
  let total = 0n;
  const lines = items.map((i) => {
    const p = byId.get(i.product_id);
    if (!p) return { product_id: i.product_id, name: i.name, sku: i.sku, qty: String(i.qty), unavailable: true as const };
    const amount = lineAmount(toCents(p.price), String(i.qty));
    total += amount;
    return { ...p, qty: String(i.qty), amount: centsToString(amount), unavailable: false as const };
  });
  return { contract, lines, total: centsToString(total) };
}

/**
 * Отправка заказа. Цены и скидки пересчитываются на дату заказа. Кредитный лимит и просрочка
 * не блокируют заказ: он уходит менеджеру на согласование с причиной.
 */
export async function submitCart(
  sql: Sql, user: User & { counterparty_id: string }, contractId: string, comment: string | null,
  opts: { basis?: 'manual' | 'budget' | 'stock'; delivery?: 'delivery' | 'pickup' } = {},
) {
  const { contract, lines, total } = await cartWithPrices(sql, user, contractId);
  if (lines.length === 0) throw new PortalError('Корзина пуста');
  if (lines.some((l) => l.unavailable)) {
    throw new PortalError('В корзине есть товары, которых больше нет в каталоге. Удалите их и отправьте заказ снова.');
  }

  return sql.begin(async (tx) => {
    const reasons: string[] = [];
    const [bal] = await tx`select debt, overdue from balances where tenant_id = ${user.tenant_id} and contract_id = ${contract.id}`;
    if (bal && toCents(String(bal.overdue)) > 0n) {
      reasons.push(`Просроченная задолженность ${fmtMoney(String(bal.overdue), contract.currency)}`);
    }
    if (contract.credit_limit !== null) {
      const [open] = await tx`
        select coalesce(sum(total), 0) as s from orders
        where contract_id = ${contract.id} and status in ${tx(OPEN_STATUSES)}`;
      const exposure = toCents(bal ? String(bal.debt) : '0') + toCents(String(open.s)) + toCents(total);
      if (exposure > toCents(String(contract.credit_limit))) {
        reasons.push(
          `Превышен кредитный лимит ${fmtMoney(String(contract.credit_limit), contract.currency)}: ` +
          `долг с открытыми заказами и этим заказом — ${fmtMoney(exposure, contract.currency)}`,
        );
      }
    }
    const status = reasons.length > 0 ? 'needs_approval' : 'submitted';

    const [order] = await tx`
      insert into orders (tenant_id, counterparty_id, contract_id, currency, order_date, status, total, comment,
                          approval_reason, created_by, basis, delivery_method)
      values (${user.tenant_id}, ${user.counterparty_id}, ${contract.id}, ${contract.currency}, ${todayKz()},
              ${status}, ${total}, ${comment}, ${reasons.join('. ') || null}, ${user.user_id},
              ${opts.basis ?? 'manual'}, ${opts.delivery ?? 'delivery'})
      returning id, number`;

    let n = 0;
    for (const l of lines) {
      if (l.unavailable) continue;
      await tx`
        insert into order_lines (order_id, line_no, product_id, qty, base_price, discount_pct, price, amount, agreement_id)
        values (${order.id}, ${++n}, ${l.product_id}, ${l.qty}, ${l.base_price}, ${l.discount_pct}, ${l.price},
                ${l.amount}, ${l.agreement_id})`;
    }
    await tx`
      insert into order_status_history (order_id, status, actor, comment)
      values (${order.id}, ${status}, ${actorOf(user)}, ${reasons.join('. ') || null})`;
    await tx`delete from cart_items where user_id = ${user.user_id} and contract_id = ${contract.id}`;
    return { number: order.number as string, status };
  });
}

/** Контрагент может отменить заказ, пока менеджер его не подтвердил. */
export async function cancelByClient(sql: Sql, user: User & { counterparty_id: string }, number: string) {
  await sql.begin(async (tx) => {
    const [o] = await tx`
      select id, status from orders
      where tenant_id = ${user.tenant_id} and counterparty_id = ${user.counterparty_id} and number = ${number}
      for update`;
    if (!o) throw new PortalError('Заказ не найден');
    if (!['submitted', 'needs_approval'].includes(o.status)) {
      throw new PortalError('Заказ уже подтверждён менеджером — для отмены свяжитесь с ним');
    }
    await tx`update orders set status = 'cancelled', updated_at = now() where id = ${o.id}`;
    await tx`insert into order_status_history (order_id, status, actor, comment)
             values (${o.id}, 'cancelled', ${actorOf(user)}, 'Отменён контрагентом')`;
  });
}

// ───────── Менеджер ─────────

async function lockForManager(tx: Sql, user: User, number: string) {
  const [o] = await tx`select id, status, invoice_guid_1c, exchange_error_code from orders
                       where tenant_id = ${user.tenant_id} and number = ${number} for update`;
  if (!o) throw new PortalError('Заказ не найден');
  return o;
}

/** Подтверждение: заказ уходит в 1С (попадает в orders/pending). */
export async function confirmOrder(sql: Sql, user: User, number: string, comment: string | null, readyDate: string) {
  await sql.begin(async (tx) => {
    const o = await lockForManager(tx as unknown as Sql, user, number);
    if (!['submitted', 'needs_approval'].includes(o.status)) throw new PortalError('Заказ не ожидает подтверждения');
    await tx`update orders set status = 'confirmed', confirmed_by = ${user.user_id}, confirmed_at = now(),
                               ready_date = ${readyDate}, updated_at = now()
             where id = ${o.id}`;
    const ready = `Дата готовности: ${readyDate.split('-').reverse().join('.')}`;
    const base = comment || (o.status === 'needs_approval' ? 'Согласован менеджером' : null);
    await tx`insert into order_status_history (order_id, status, actor, comment)
             values (${o.id}, 'confirmed', ${actorOf(user)}, ${base ? `${base}. ${ready}` : ready})`;
  });
}

export async function rejectOrder(sql: Sql, user: User, number: string, comment: string) {
  if (!comment.trim()) throw new PortalError('Укажите причину — её увидит контрагент');
  await sql.begin(async (tx) => {
    const o = await lockForManager(tx as unknown as Sql, user, number);
    if (!['submitted', 'needs_approval', 'confirmed'].includes(o.status) || o.invoice_guid_1c) {
      throw new PortalError('Заказ со счётом из 1С отклонить нельзя — отмените счёт в 1С');
    }
    await tx`update orders set status = 'rejected', updated_at = now() where id = ${o.id}`;
    await tx`insert into order_status_history (order_id, status, actor, comment)
             values (${o.id}, 'rejected', ${actorOf(user)}, ${comment.trim()})`;
  });
}

/** «Повторить»: снимает ошибку обмена, и заказ снова попадает в выдачу для 1С. */
export async function retryExchange(sql: Sql, user: User, number: string) {
  await sql.begin(async (tx) => {
    const o = await lockForManager(tx as unknown as Sql, user, number);
    if (!o.exchange_error_code) throw new PortalError('По заказу нет ошибки обмена');
    await tx`update orders set exchange_error_code = null, exchange_error_message = null, updated_at = now() where id = ${o.id}`;
    await tx`insert into order_status_history (order_id, status, actor, comment)
             values (${o.id}, ${o.status}, ${actorOf(user)}, 'Повторная отправка в 1С')`;
  });
}

/**
 * Менеджер правит позиции до подтверждения: меняет количество, убирает, добавляет (например, новинку или забытую позицию).
 * Цены уже оформленных строк не меняются; новые строки — по каталогу договора на дату заказа (со скидками).
 * qty — новое количество по товарам (0 — убрать). Клиент видит изменения в ходе заказа.
 */
export async function editOrderLines(sql: Sql, user: User, number: string, qty: Map<string, string>, note: string | null) {
  await sql.begin(async (tx) => {
    const o = await lockForManager(tx as unknown as Sql, user, number);
    if (!['submitted', 'needs_approval'].includes(o.status)) throw new PortalError('Позиции меняются только до подтверждения');
    const [full] = await tx`select o.order_date, o.contract_id, c.price_type_id, o.currency from orders o
                            join contracts c on c.id = o.contract_id where o.id = ${o.id}`;
    const lines = await tx`select l.*, p.name from order_lines l join products p on p.id = l.product_id
                           where l.order_id = ${o.id} order by l.line_no`;
    const have = new Map(lines.map((l) => [l.product_id as string, l]));
    const added = [...qty.entries()].filter(([pid, q]) => !have.has(pid) && toMilli(q) > 0n).map(([pid]) => pid);
    const date = typeof full.order_date === 'string' ? full.order_date : full.order_date.toISOString().slice(0, 10);
    const priced = added.length
      ? await catalogFor(tx as unknown as Sql, user.tenant_id, { id: full.contract_id, price_type_id: full.price_type_id }, date, added)
      : [];
    if (priced.length !== added.length) throw new PortalError('У части добавленных товаров нет цены по договору на дату заказа');

    const changes: string[] = [];
    for (const l of lines) {
      const q = qty.get(l.product_id);
      if (q === undefined || toMilli(q) === toMilli(String(l.qty))) continue;
      if (toMilli(q) === 0n) {
        await tx`delete from order_lines where id = ${l.id}`;
        changes.push(`убрано: ${l.name}`);
      } else {
        await tx`update order_lines set qty = ${q}, amount = ${centsToString(lineAmount(toCents(String(l.price)), q))} where id = ${l.id}`;
        changes.push(`${l.name}: ${Number(l.qty)} → ${Number(q)}`);
      }
    }
    let n = lines.reduce((m, l) => Math.max(m, Number(l.line_no)), 0);
    for (const p of priced) {
      const q = qty.get(p.product_id)!;
      await tx`insert into order_lines (order_id, line_no, product_id, qty, base_price, discount_pct, price, amount, agreement_id)
               values (${o.id}, ${++n}, ${p.product_id}, ${q}, ${p.base_price}, ${p.discount_pct}, ${p.price},
                       ${centsToString(lineAmount(toCents(p.price), q))}, ${p.agreement_id})`;
      changes.push(`добавлено${p.is_new ? ' (новинка)' : ''}: ${p.name} — ${Number(q)} ${p.unit}`);
    }
    if (changes.length === 0) throw new PortalError('Изменений нет');
    const [left] = await tx`select count(*)::int as n, coalesce(sum(amount), 0) as total from order_lines where order_id = ${o.id}`;
    if (left.n === 0) throw new PortalError('В заказе должна остаться хотя бы одна позиция — или отклоните заказ');
    // Нумерация строк подряд: 1С получает line по порядку.
    await tx`update order_lines l set line_no = r.rn + 100000 from (
               select id, row_number() over (order by line_no) as rn from order_lines where order_id = ${o.id}) r where l.id = r.id`;
    await tx`update order_lines set line_no = line_no - 100000 where order_id = ${o.id}`;
    await tx`update orders set total = ${left.total}, updated_at = now() where id = ${o.id}`;
    await tx`insert into order_status_history (order_id, status, actor, comment)
             values (${o.id}, ${o.status}, ${actorOf(user)},
                     ${`Менеджер изменил заказ: ${changes.join('; ')}. Сумма ${fmtMoney(String(left.total), full.currency)}${note ? `. ${note}` : ''}`})`;
  });
}
