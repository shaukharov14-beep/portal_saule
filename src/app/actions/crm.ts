'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireManager } from '@/lib/auth';
import { db, type Sql } from '@/lib/db';
import { backWith } from '@/lib/portal/context';
import { ACTIVITY_KINDS, parseMonth, STAGE_LABEL, STAGES, type Stage } from '@/lib/portal/crm';
import { toCents } from '@/lib/money';

const UUID = /^[0-9a-f-]{36}$/i;
const cardPath = (id: string) => `/manager/sales/client/${id}`;
const text = (form: FormData, key: string, max = 500) => String(form.get(key) ?? '').trim().slice(0, max) || null;

async function counterparty(sql: Sql, tenantId: string, id: string) {
  if (!UUID.test(id)) return null;
  const [cp] = await sql`select id from counterparties where id = ${id} and tenant_id = ${tenantId} and not deleted`;
  return cp ?? null;
}

/** Смена этапа с записью в журнал. Возвращает false, если этап не изменился. */
async function changeStage(sql: Sql, tenantId: string, userId: string, id: string, stage: Stage) {
  const [old] = await sql`select stage from crm_accounts where counterparty_id = ${id}`;
  const from = old?.stage ?? 'active';
  await sql`
    insert into crm_accounts (counterparty_id, tenant_id, stage, updated_by)
    values (${id}, ${tenantId}, ${stage}, ${userId})
    on conflict (counterparty_id) do update set stage = excluded.stage, updated_at = now(), updated_by = excluded.updated_by`;
  if (from === stage) return false;
  await sql`
    insert into crm_activities (tenant_id, counterparty_id, kind, body, created_by)
    values (${tenantId}, ${id}, 'stage', ${`${STAGE_LABEL[from]} → ${STAGE_LABEL[stage]}`}, ${userId})`;
  return true;
}

/** Перетаскивание карточки на доске. */
export async function crmMoveStage(counterpartyId: string, stage: string) {
  const u = await requireManager();
  const sql = db();
  if (!(STAGES as readonly string[]).includes(stage)) return { ok: false, error: 'Неизвестный этап' };
  if (!(await counterparty(sql, u.tenant_id, counterpartyId))) return { ok: false, error: 'Контрагент не найден' };
  await changeStage(sql, u.tenant_id, u.user_id, counterpartyId, stage as Stage);
  revalidatePath('/manager/sales', 'layout');
  return { ok: true };
}

/** Карточка CRM: этап, территория, ответственный, следующее действие. */
export async function crmSaveAccount(form: FormData) {
  const u = await requireManager();
  const sql = db();
  const id = String(form.get('counterparty_id') ?? '');
  if (!(await counterparty(sql, u.tenant_id, id))) redirect('/manager/sales');
  const back = cardPath(id);
  const stage = String(form.get('stage') ?? 'active');
  if (!(STAGES as readonly string[]).includes(stage)) redirect(backWith(back, 'err', 'Неизвестный этап'));
  const ownerId = String(form.get('owner_user_id') ?? '') || null;
  if (ownerId) {
    const [o] = await sql`select 1 from profiles where user_id = ${ownerId} and tenant_id = ${u.tenant_id} and role in ('manager', 'admin')`;
    if (!o) redirect(backWith(back, 'err', 'Ответственный не найден'));
  }
  const nextDate = String(form.get('next_action_date') ?? '');
  if (nextDate && !/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) redirect(backWith(back, 'err', 'Дата указана с ошибкой'));
  const nextAction = text(form, 'next_action');
  if (nextDate && !nextAction) redirect(backWith(back, 'err', 'Укажите, что нужно сделать к этой дате'));

  await changeStage(sql, u.tenant_id, u.user_id, id, stage as Stage);
  await sql`
    update crm_accounts set territory = ${text(form, 'territory', 200)}, owner_user_id = ${ownerId},
           next_action = ${nextAction}, next_action_date = ${nextDate || null}, updated_at = now(), updated_by = ${u.user_id}
    where counterparty_id = ${id}`;
  revalidatePath('/manager/sales', 'layout');
  redirect(backWith(back, 'ok', 'Карточка сохранена'));
}

/** Касание: звонок, встреча, выезд, заметка. С флажком done — закрывает следующее действие. */
export async function crmAddActivity(form: FormData) {
  const u = await requireManager();
  const sql = db();
  const id = String(form.get('counterparty_id') ?? '');
  if (!(await counterparty(sql, u.tenant_id, id))) redirect('/manager/sales');
  const back = cardPath(id);
  const kind = String(form.get('kind') ?? 'note');
  const body = text(form, 'body', 4000);
  const done = form.get('done') === '1';
  if (!(ACTIVITY_KINDS as readonly string[]).includes(kind)) redirect(backWith(back, 'err', 'Неизвестный тип записи'));
  if (!body && !done) redirect(backWith(back, 'err', 'Напишите, о чём договорились'));

  if (body) {
    await sql`insert into crm_activities (tenant_id, counterparty_id, kind, body, created_by)
              values (${u.tenant_id}, ${id}, ${kind}, ${body}, ${u.user_id})`;
  }
  if (done) {
    const [a] = await sql`select next_action from crm_accounts where counterparty_id = ${id}`;
    if (a?.next_action) {
      await sql`insert into crm_activities (tenant_id, counterparty_id, kind, body, created_by)
                values (${u.tenant_id}, ${id}, 'task_done', ${a.next_action}, ${u.user_id})`;
    }
    await sql`update crm_accounts set next_action = null, next_action_date = null, updated_at = now(), updated_by = ${u.user_id}
              where counterparty_id = ${id}`;
  }
  revalidatePath('/manager/sales', 'layout');
  redirect(backWith(back, 'ok', done ? 'Записано, следующее действие закрыто — назначьте новое' : 'Записано в журнал'));
}

const intOrNull = (v: FormDataEntryValue | null) => {
  const s = String(v ?? '').replace(/\s/g, '');
  if (!s) return null;
  return /^\d{1,7}$/.test(s) ? Number(s) : NaN;
};

/** Показатели территории за месяц (АКБ, ОКБ, sell-out). Повторный ввод за тот же месяц заменяет значения. */
export async function territorySave(form: FormData) {
  const u = await requireManager();
  const sql = db();
  const id = String(form.get('counterparty_id') ?? '');
  if (!(await counterparty(sql, u.tenant_id, id))) redirect('/manager/sales');
  const back = cardPath(id);
  const month = parseMonth(String(form.get('month') ?? ''));
  if (!month) redirect(backWith(back, 'err', 'Выберите месяц'));
  const akb = intOrNull(form.get('akb'));
  const okb = intOrNull(form.get('okb'));
  if (akb === null || Number.isNaN(akb)) redirect(backWith(back, 'err', 'АКБ — целое число точек'));
  if (Number.isNaN(okb)) redirect(backWith(back, 'err', 'ОКБ — целое число точек'));
  if (okb !== null && akb > okb) redirect(backWith(back, 'err', 'АКБ не может быть больше ОКБ'));
  const rawAmount = String(form.get('sellout_amount') ?? '').replace(/\s/g, '').replace(',', '.');
  if (rawAmount && !/^\d{1,13}(\.\d{1,2})?$/.test(rawAmount)) redirect(backWith(back, 'err', 'Сумма sell-out указана с ошибкой'));
  const amount = rawAmount ? rawAmount : null;
  if (amount && toCents(amount) > 0n && akb === 0) redirect(backWith(back, 'err', 'Есть продажи, но АКБ = 0'));
  const [main] = await sql`
    select currency from contracts where counterparty_id = ${id} order by active desc, contract_date desc nulls last limit 1`;
  if (!main) redirect(backWith(back, 'err', 'У контрагента нет договора — неизвестна валюта'));

  await sql`
    insert into territory_stats (counterparty_id, month, tenant_id, okb, akb, sellout_amount, currency, comment, updated_by)
    values (${id}, ${month}, ${u.tenant_id}, ${okb}, ${akb}, ${amount}, ${main.currency}, ${text(form, 'comment', 500)}, ${u.user_id})
    on conflict (counterparty_id, month) do update set
      okb = excluded.okb, akb = excluded.akb, sellout_amount = excluded.sellout_amount, currency = excluded.currency,
      comment = excluded.comment, updated_at = now(), updated_by = excluded.updated_by`;
  revalidatePath('/manager/sales', 'layout');
  redirect(backWith(back, 'ok', 'Показатели сохранены'));
}

export async function territoryDelete(form: FormData) {
  const u = await requireManager();
  const sql = db();
  const id = String(form.get('counterparty_id') ?? '');
  if (!(await counterparty(sql, u.tenant_id, id))) redirect('/manager/sales');
  const month = parseMonth(String(form.get('month') ?? ''));
  if (month) await sql`delete from territory_stats where counterparty_id = ${id} and month = ${month} and tenant_id = ${u.tenant_id}`;
  revalidatePath('/manager/sales', 'layout');
  redirect(backWith(cardPath(id), 'ok', 'Показатели за месяц удалены'));
}
