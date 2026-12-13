// Жизнь заказа после отправки: дата готовности, файлы к заказу, «зелёное сальдо» на дату отгрузки, приёмка и претензии.
import type { Sql } from '../db';
import { actorOf, type User } from '../auth';
import { FileError, saveUpload } from '../files';
import { fmtMoney, toCents, todayKz } from '../money';
import { PortalError } from './orders';

export const ORDER_FILE_CATEGORY: Record<string, string> = {
  poa: 'Доверенность',
  payment_order: 'Платёжное поручение',
  claim: 'Акт претензии',
  other: 'Прочее',
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f-]{36}$/i;

type OrderRow = {
  id: string; tenant_id: string; contract_id: string; counterparty_id: string; status: string; payment_status: string;
  total: string; currency: string; delivery_method: string; invoice_guid_1c: string | null;
  po_manager_at: Date | null; po_accountant_at: Date | null;
};

async function history(tx: Sql, orderId: string, status: string, user: User, comment: string) {
  await tx`insert into order_status_history (order_id, status, actor, comment)
           values (${orderId}, ${status}, ${actorOf(user)}, ${comment})`;
}

async function findOrder(tx: Sql, user: User, number: string, lock = false) {
  const [o] = await tx`
    select * from orders where tenant_id = ${user.tenant_id} and number = ${number}
      ${user.role === 'client' ? tx`and counterparty_id = ${user.counterparty_id}` : tx``}
      ${lock ? tx`for update` : tx``}`;
  if (!o) throw new PortalError('Заказ не найден');
  return o as unknown as OrderRow & Record<string, unknown>;
}

// ───────── Дата готовности ─────────

export function parseReadyDate(raw: FormDataEntryValue | null, required: boolean): string | null {
  const s = String(raw ?? '').trim();
  if (!s) {
    if (required) throw new PortalError('Укажите дату готовности заказа — её увидит клиент');
    return null;
  }
  if (!DATE_RE.test(s)) throw new PortalError('Дата готовности указана с ошибкой');
  if (s < todayKz()) throw new PortalError('Дата готовности не может быть в прошлом');
  return s;
}

export async function setReadyDate(sql: Sql, user: User, number: string, date: string) {
  await sql.begin(async (tx) => {
    const o = await findOrder(tx as unknown as Sql, user, number, true);
    if (!['confirmed', 'invoiced'].includes(o.status)) throw new PortalError('Дату готовности меняют до отгрузки');
    await tx`update orders set ready_date = ${date}, updated_at = now() where id = ${o.id}`;
    await history(tx as unknown as Sql, o.id, o.status, user, `Дата готовности: ${date.split('-').reverse().join('.')}`);
  });
}

// ───────── Файлы к заказу ─────────

export async function listOrderFiles(sql: Sql, orderId: string) {
  return sql`
    select ofl.id, ofl.category, ofl.note, ofl.created_at, ofl.file_id, ofl.uploaded_by,
           f.name as file_name, f.size_bytes, p.full_name as uploaded_by_name, p.role as uploaded_by_role
    from order_files ofl
    join files f on f.id = ofl.file_id
    left join profiles p on p.user_id = ofl.uploaded_by
    where ofl.order_id = ${orderId} and ofl.deleted_at is null
    order by ofl.created_at`;
}

export type OrderFile = Awaited<ReturnType<typeof listOrderFiles>>[number];

export async function addOrderFile(sql: Sql, user: User, number: string, form: FormData) {
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) throw new PortalError('Выберите файл');
  const category = String(form.get('category') ?? '');
  if (!(category in ORDER_FILE_CATEGORY)) throw new PortalError('Выберите тип документа');
  const note = String(form.get('note') ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || null;
  try {
    await sql.begin(async (tx) => {
      const o = await findOrder(tx as unknown as Sql, user, number, true);
      if (['rejected', 'cancelled'].includes(o.status)) throw new PortalError('Заказ отменён — файлы к нему не загружаются');
      const fileId = await saveUpload(tx, user.tenant_id, file);
      await tx`insert into order_files (tenant_id, order_id, file_id, category, note, uploaded_by)
               values (${user.tenant_id}, ${o.id}, ${fileId}, ${category}, ${note}, ${user.user_id})`;
      await history(tx as unknown as Sql, o.id, o.status, user, `Загружен файл: ${ORDER_FILE_CATEGORY[category]}${note ? ` — ${note}` : ''}`);
    });
  } catch (e) {
    if (e instanceof FileError) throw new PortalError(e.message);
    throw e;
  }
}

/** Клиент удаляет только свои файлы, менеджер — любые. Удаление мягкое. */
export async function removeOrderFile(sql: Sql, user: User, number: string, id: string) {
  if (!UUID_RE.test(id)) throw new PortalError('Файл не найден');
  await sql.begin(async (tx) => {
    const o = await findOrder(tx as unknown as Sql, user, number, true);
    const rows = await tx`
      update order_files set deleted_at = now(), deleted_by = ${user.user_id}
      where id = ${id} and order_id = ${o.id} and deleted_at is null
        ${user.role === 'client' ? tx`and uploaded_by = ${user.user_id}` : tx``}
      returning category`;
    if (rows.length === 0) throw new PortalError(user.role === 'client' ? 'Удалить можно только файл, который загрузили вы' : 'Файл не найден');
    await history(tx as unknown as Sql, o.id, o.status, user, `Удалён файл: ${ORDER_FILE_CATEGORY[rows[0].category]}`);
  });
}

// ───────── Готовность к отгрузке («зелёное сальдо») ─────────

export type Check = { key: string; label: string; state: 'ok' | 'wait' | 'bad'; note: string };
export type Readiness = { applies: boolean; green: boolean; prepay: boolean; checks: Check[] };

/**
 * Условия отгрузки по договору:
 *  - предоплата (отсрочка 0 дн.): счёт оплачен и оплата пришла из 1С; исключение — клиент приложил платёжное поручение,
 *    и отгрузку согласовали менеджер и бухгалтер завода;
 *  - отсрочка: нет просрочки по прошлым заказам (сальдо 1С);
 *  - кредитный лимит: долг + этот заказ не больше лимита;
 *  - самовывоз: приложена доверенность на водителя.
 */
export async function readiness(sql: Sql, order: OrderRow, files: { category: string }[]): Promise<Readiness> {
  const applies = ['confirmed', 'invoiced'].includes(order.status);
  const [c] = await sql`select payment_delay_days, credit_limit from contracts where id = ${order.contract_id}`;
  const [bal] = await sql`select debt, overdue from balances where contract_id = ${order.contract_id}`;
  const prepay = Number(c?.payment_delay_days ?? 0) === 0;
  const cur = order.currency;
  const has = (cat: string) => files.some((f) => f.category === cat);
  const checks: Check[] = [];

  if (prepay) {
    if (order.payment_status === 'paid') {
      checks.push({ key: 'pay', label: 'Предоплата', state: 'ok', note: 'Счёт оплачен, оплата получена в 1С' });
    } else if (has('payment_order') && order.po_manager_at && order.po_accountant_at) {
      checks.push({ key: 'pay', label: 'Предоплата', state: 'ok', note: 'Отгрузка по платёжному поручению согласована менеджером и бухгалтером' });
    } else if (has('payment_order')) {
      const who = [!order.po_manager_at && 'менеджера', !order.po_accountant_at && 'бухгалтера'].filter(Boolean).join(' и ');
      checks.push({ key: 'pay', label: 'Предоплата', state: 'wait', note: `Платёжное поручение приложено — ждёт согласования ${who} завода` });
    } else {
      checks.push({
        key: 'pay', label: 'Предоплата', state: 'wait',
        note: order.invoice_guid_1c
          ? `Счёт ${order.payment_status === 'partial' ? 'оплачен частично' : 'не оплачен'}. Оплатите счёт или приложите платёжное поручение`
          : 'Ждём счёт из 1С — после него оплатите или приложите платёжное поручение',
      });
    }
  } else {
    const overdue = bal ? toCents(String(bal.overdue)) : 0n;
    checks.push(overdue > 0n
      ? { key: 'overdue', label: `Отсрочка ${c.payment_delay_days} дн.`, state: 'bad', note: `Просрочка по прошлым заказам ${fmtMoney(overdue, cur)} — погасите до отгрузки` }
      : { key: 'overdue', label: `Отсрочка ${c.payment_delay_days} дн.`, state: 'ok', note: bal ? 'Просрочек нет' : 'Сальдо из 1С ещё не приходило' });
  }

  if (c?.credit_limit !== null && c?.credit_limit !== undefined) {
    const exposure = (bal ? toCents(String(bal.debt)) : 0n) + toCents(String(order.total));
    const limit = toCents(String(c.credit_limit));
    checks.push(exposure > limit
      ? { key: 'limit', label: 'Кредитный лимит', state: 'bad', note: `Долг и этот заказ — ${fmtMoney(exposure, cur)}, лимит ${fmtMoney(limit, cur)}` }
      : { key: 'limit', label: 'Кредитный лимит', state: 'ok', note: `Долг и этот заказ — ${fmtMoney(exposure, cur)} из ${fmtMoney(limit, cur)}` });
  }

  if (order.delivery_method === 'pickup') {
    checks.push(has('poa')
      ? { key: 'poa', label: 'Доверенность на водителя', state: 'ok', note: 'Приложена' }
      : { key: 'poa', label: 'Доверенность на водителя', state: 'wait', note: 'Самовывоз: приложите доверенность на водителя' });
  }

  return { applies, prepay, checks, green: checks.every((x) => x.state === 'ok') };
}

/** Согласование отгрузки по платёжному поручению: нужны два разных сотрудника — менеджер и бухгалтер. */
export async function approvePaymentOrder(sql: Sql, user: User, number: string, as: 'manager' | 'accountant') {
  await sql.begin(async (tx) => {
    const o = await findOrder(tx as unknown as Sql, user, number, true);
    if (!['confirmed', 'invoiced'].includes(o.status)) throw new PortalError('Согласование нужно только до отгрузки');
    const [pp] = await tx`select 1 from order_files where order_id = ${o.id} and category = 'payment_order' and deleted_at is null limit 1`;
    if (!pp) throw new PortalError('Клиент ещё не приложил платёжное поручение');
    const other = as === 'manager' ? o.po_accountant_by : o.po_manager_by;
    if (other === user.user_id) throw new PortalError('Менеджер и бухгалтер должны быть разными сотрудниками');
    if (as === 'manager') {
      if (o.po_manager_at) throw new PortalError('Менеджер уже согласовал');
      await tx`update orders set po_manager_by = ${user.user_id}, po_manager_at = now(), updated_at = now() where id = ${o.id}`;
    } else {
      if (o.po_accountant_at) throw new PortalError('Бухгалтер уже согласовал');
      await tx`update orders set po_accountant_by = ${user.user_id}, po_accountant_at = now(), updated_at = now() where id = ${o.id}`;
    }
    await history(tx as unknown as Sql, o.id, o.status, user,
      `Отгрузка по платёжному поручению согласована (${as === 'manager' ? 'менеджер' : 'бухгалтер'})`);
  });
}

// ───────── Приёмка ─────────

/** Клиент подтверждает получение без претензий или заявляет претензию (нужен акт претензии). */
export async function confirmReceipt(sql: Sql, user: User, number: string, kind: 'received' | 'claim', comment: string) {
  await sql.begin(async (tx) => {
    const o = await findOrder(tx as unknown as Sql, user, number, true);
    if (!['shipped', 'closed'].includes(o.status)) throw new PortalError('Приёмка доступна после отгрузки');
    if (o.receipt_status === 'received' || o.receipt_status === 'resolved') throw new PortalError('Приёмка по заказу уже завершена');
    if (kind === 'claim') {
      if (!comment.trim()) throw new PortalError('Опишите претензию: что не так с товаром или количеством');
      const [act] = await tx`select 1 from order_files where order_id = ${o.id} and category = 'claim' and deleted_at is null limit 1`;
      if (!act) throw new PortalError('Приложите акт претензии (раздел «Файлы к заказу»), затем отправьте претензию');
    }
    await tx`update orders set receipt_status = ${kind}, receipt_at = now(), receipt_by = ${user.user_id},
                               receipt_comment = ${comment.trim() || null}, updated_at = now()
             where id = ${o.id}`;
    await history(tx as unknown as Sql, o.id, o.status, user,
      kind === 'received' ? 'Товар получен, претензий нет' : `Претензия: ${comment.trim()}`);
  });
}

/** Менеджер закрывает претензию с решением. */
export async function resolveClaim(sql: Sql, user: User, number: string, comment: string) {
  if (!comment.trim()) throw new PortalError('Опишите решение по претензии — его увидит клиент');
  await sql.begin(async (tx) => {
    const o = await findOrder(tx as unknown as Sql, user, number, true);
    if (o.receipt_status !== 'claim') throw new PortalError('По заказу нет открытой претензии');
    await tx`update orders set receipt_status = 'resolved', updated_at = now() where id = ${o.id}`;
    await history(tx as unknown as Sql, o.id, o.status, user, `Претензия урегулирована: ${comment.trim()}`);
  });
}

/** Итоговое состояние заказа для клиента: «Завершён» — получен без претензий (или претензия урегулирована). */
export function receiptLabel(status: string | null): { text: string; tone: string } | null {
  if (status === 'received') return { text: 'Получен без претензий', tone: 'ok' };
  if (status === 'claim') return { text: 'Претензия', tone: 'bad' };
  if (status === 'resolved') return { text: 'Претензия урегулирована', tone: 'ok' };
  return null;
}

// ───────── Настройки ─────────

export async function getOrderSettings(sql: Sql, tenantId: string) {
  const [r] = await sql`select stock_cover_days from order_settings where tenant_id = ${tenantId}`;
  return { stock_cover_days: r ? Number(r.stock_cover_days) : 28 };
}

export async function saveOrderSettings(sql: Sql, user: User, coverDays: number) {
  if (!Number.isInteger(coverDays) || coverDays < 7 || coverDays > 120) throw new PortalError('Запас — от 7 до 120 дней');
  await sql`
    insert into order_settings (tenant_id, stock_cover_days, updated_by) values (${user.tenant_id}, ${coverDays}, ${user.user_id})
    on conflict (tenant_id) do update set stock_cover_days = excluded.stock_cover_days, updated_by = excluded.updated_by, updated_at = now()`;
}
