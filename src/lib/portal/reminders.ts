// Платёжный календарь и напоминания об оплате.
// 1С присылает сальдо по договору (долг и просрочку), но не разбивку по накладным. Портал восстанавливает график:
// открытым считается долг по последним отгрузкам договора — от новых к старым, пока сумма не наберёт долг из 1С
// (оплаты гасят самые старые отгрузки). Срок оплаты отгрузки = дата + отсрочка договора.
// Напоминание — письмо сотрудникам клиента (владелец и бухгалтер, иначе все) через Resend. Одно напоминание
// каждого вида (за 3 дня, в день оплаты, просрочка) по отгрузке; повторно — только вручную.
import type { Sql } from '../db';
import { sendMail } from '../notify';
import { centsToString, fmtDate, fmtMoney, plusDays, toCents, todayKz } from '../money';
import { missingMigration } from './msl';
import { PortalError } from './orders';

export type DueStatus = 'overdue' | 'due' | 'before' | 'later';
export const DUE_LABEL: Record<DueStatus, string> = { overdue: 'Просрочено', due: 'Сегодня', before: 'Скоро', later: 'Позже' };
export const DUE_TONE: Record<DueStatus, string> = { overdue: 'bad', due: 'warn', before: 'info', later: '' };
export const BEFORE_DAYS = 3;

export type DueItem = {
  counterparty_id: string; counterparty: string; contract_id: string; contract: string; currency: string;
  document_id: string; number: string | null; doc_date: string; due_date: string; open: bigint; amount: bigint;
  status: DueStatus; days: number; reminded: { kind: string; sent_at: string }[];
};

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

/** Открытые отгрузки с датами оплаты по всем договорам с долгом (или одного клиента). */
export async function paymentSchedule(sql: Sql, tenantId: string, counterpartyId?: string): Promise<{ items: DueItem[]; migrated: boolean }> {
  const today = todayKz();
  const one = counterpartyId ? sql`and cp.id = ${counterpartyId}` : sql``;
  const contracts = await sql`
    select c.id, c.number, c.currency, c.payment_delay_days, b.debt, cp.id as cp_id, cp.name as cp_name
    from balances b join contracts c on c.id = b.contract_id join counterparties cp on cp.id = c.counterparty_id
    where b.tenant_id = ${tenantId} and not cp.deleted and b.debt > 0 ${one}`;
  if (!contracts.length) return { items: [], migrated: true };
  const ids = contracts.map((c) => c.id as string);
  const docs = await sql`
    select id, contract_id, number, doc_date, amount from documents
    where tenant_id = ${tenantId} and kind = 'shipment' and not deleted and contract_id = any(${ids}::uuid[]) and amount > 0 and doc_date is not null
    order by contract_id, doc_date desc, created_at desc`;
  let reminded: { document_id: string; kind: string; sent_at: Date }[] = [];
  let migrated = true;
  try {
    reminded = (await sql`
      select document_id, kind, sent_at from payment_reminders
      where tenant_id = ${tenantId} and document_id in (select id from documents where contract_id = any(${ids}::uuid[])) and error is null
      order by sent_at`) as unknown as typeof reminded;
  } catch (e) {
    if (!missingMigration(e)) throw e;
    migrated = false;
  }
  const remBy = new Map<string, { kind: string; sent_at: string }[]>();
  for (const r of reminded) {
    if (!remBy.has(r.document_id)) remBy.set(r.document_id, []);
    remBy.get(r.document_id)!.push({ kind: r.kind, sent_at: new Date(r.sent_at).toISOString() });
  }
  const docsBy = new Map<string, typeof docs>();
  for (const d of docs) {
    const list = docsBy.get(d.contract_id) ?? ([] as unknown as typeof docs);
    list.push(d);
    docsBy.set(d.contract_id, list);
  }

  const items: DueItem[] = [];
  for (const c of contracts) {
    let left = toCents(String(c.debt));
    for (const d of docsBy.get(c.id) ?? []) {
      if (left <= 0n) break;
      const amount = toCents(String(d.amount));
      const open = amount < left ? amount : left;
      left -= open;
      const docDate = iso(d.doc_date);
      const due = plusDays(docDate, Number(c.payment_delay_days) || 0);
      const days = daysBetween(today, due);
      const status: DueStatus = days < 0 ? 'overdue' : days === 0 ? 'due' : days <= BEFORE_DAYS ? 'before' : 'later';
      items.push({
        counterparty_id: c.cp_id, counterparty: c.cp_name, contract_id: c.id, contract: c.number, currency: c.currency,
        document_id: d.id, number: d.number, doc_date: docDate, due_date: due, open, amount, status, days,
        reminded: remBy.get(d.id) ?? [],
      });
    }
  }
  items.sort((a, b) => a.due_date.localeCompare(b.due_date) || a.counterparty.localeCompare(b.counterparty, 'ru'));
  return { items, migrated };
}

const sinceText = (i: DueItem) =>
  i.status === 'overdue' ? `просрочено на ${-i.days} дн.` : i.status === 'due' ? 'срок оплаты сегодня' : `оплатить до ${fmtDate(i.due_date)}`;

/** Получатели: активные сотрудники клиента с почтой — владелец и бухгалтер, а если их нет, все. */
async function recipients(sql: Sql, tenantId: string, counterpartyId: string): Promise<string[]> {
  const rows = await sql`
    select email, client_role from profiles
    where tenant_id = ${tenantId} and counterparty_id = ${counterpartyId} and role = 'client' and active and email is not null and email like '%@%'`;
  const main = rows.filter((r) => r.client_role === 'owner' || r.client_role === 'accountant');
  return [...new Set((main.length ? main : rows).map((r) => String(r.email).trim().toLowerCase()))];
}

/**
 * Письмо клиенту по отгрузкам, которые нужно оплатить (просрочка, сегодня, в ближайшие 3 дня).
 * force — ручное напоминание: включает всё; иначе только отгрузки, по которым напоминание этого вида ещё не уходило.
 */
export async function sendReminders(sql: Sql, tenantId: string, counterpartyId: string, opts: { force: boolean; by: string | null }) {
  const { items, migrated } = await paymentSchedule(sql, tenantId, counterpartyId);
  if (!migrated) throw new PortalError('Нужна миграция 0018_prototype_modules.sql: выполните её в Supabase SQL Editor');
  const due = items.filter((i) => i.status !== 'later' && (opts.force || !i.reminded.some((r) => r.kind === i.status)));
  if (!due.length) return { sent: 0, to: [] as string[], reason: 'nothing' };
  const to = await recipients(sql, tenantId, counterpartyId);
  if (!to.length) return { sent: 0, to, reason: 'no_recipients' };

  const totals = new Map<string, bigint>();
  for (const i of due) totals.set(i.currency, (totals.get(i.currency) ?? 0n) + i.open);
  const overdue = due.some((i) => i.status === 'overdue');
  const subject = overdue ? 'Напоминание: просроченная оплата по договору с КФ «Сауле»' : 'Напоминание о предстоящей оплате КФ «Сауле»';
  const lines = due.map((i) => `• Отгрузка ${i.number ?? ''} от ${fmtDate(i.doc_date)}, договор ${i.contract}: ${fmtMoney(i.open, i.currency)} — ${sinceText(i)}`);
  const text = [
    `Здравствуйте!`,
    ``,
    overdue ? 'По данным нашей бухгалтерии есть неоплаченные отгрузки:' : 'Напоминаем о ближайших оплатах по отгрузкам:',
    ...lines,
    ``,
    `Итого: ${[...totals].map(([c, v]) => fmtMoney(v, c)).join(', ')}.`,
    `Если оплата уже отправлена, просто не обращайте внимания на это письмо. Взаиморасчёты и акт сверки — в портале, раздел «Финансы».`,
    ``,
    `КФ «Сауле»`,
  ].join('\n');

  const res = await sendMail(to, subject, text);
  const error = res.sent ? null : res.reason;
  for (const i of due) {
    const kind = i.status === 'later' ? 'before' : i.status;
    await sql`
      insert into payment_reminders (tenant_id, counterparty_id, document_id, kind, due_date, amount, currency, sent_to, sent_by, error)
      values (${tenantId}, ${counterpartyId}, ${i.document_id}, ${kind}, ${i.due_date}, ${centsToString(i.open)}, ${i.currency}, ${to}, ${opts.by}, ${error})
      on conflict (document_id, kind) do update set sent_at = now(), sent_to = excluded.sent_to, sent_by = excluded.sent_by,
        error = excluded.error, amount = excluded.amount, due_date = excluded.due_date`;
  }
  return { sent: res.sent ? due.length : 0, to, reason: error };
}

/** Ручное напоминание менеджером: текст результата для экрана. */
export async function remindCounterparty(sql: Sql, tenantId: string, counterpartyId: string, userId: string): Promise<string> {
  const [cp] = await sql`select id from counterparties where id = ${counterpartyId} and tenant_id = ${tenantId} and not deleted`;
  if (!cp) throw new PortalError('Клиент не найден');
  const r = await sendReminders(sql, tenantId, counterpartyId, { force: true, by: userId });
  if (r.reason === 'nothing') throw new PortalError('У клиента нет оплат со сроком в ближайшие 3 дня или просрочки');
  if (r.reason === 'no_recipients') throw new PortalError('У клиента нет сотрудников с почтой в портале — пригласите владельца или бухгалтера');
  if (r.reason === 'not_configured') throw new PortalError('Почта портала не настроена (RESEND_API_KEY и MAIL_FROM) — письмо не отправлено');
  if (r.reason) throw new PortalError('Почтовый сервис не принял письмо — попробуйте позже');
  return `Напоминание отправлено: ${r.to.join(', ')}`;
}

/** Автоматический обход (по расписанию): только новые напоминания. Включается переменной PAYMENT_REMINDERS_AUTO=1. */
export async function autoReminders(sql: Sql) {
  const today = todayKz();
  const cps = await sql`
    select distinct c.tenant_id, c.counterparty_id from balances b join contracts c on c.id = b.contract_id
    join counterparties cp on cp.id = c.counterparty_id
    where b.debt > 0 and not cp.deleted and cp.client_since is not null`;
  let sent = 0, skipped = 0;
  for (const c of cps) {
    const r = await sendReminders(sql, c.tenant_id, c.counterparty_id, { force: false, by: null });
    if (r.sent) sent += 1; else skipped += 1;
  }
  return { date: today, clients: cps.length, sent, skipped };
}
