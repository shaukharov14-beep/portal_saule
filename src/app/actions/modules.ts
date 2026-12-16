'use server';
// Действия модулей прототипа «пять ролей»: ранние сигналы, обязательный ассортимент, цели квартала,
// маркетинговый бюджет, напоминания об оплате.
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { plusDays, todayKz } from '@/lib/money';
import { backWith, safeBack } from '@/lib/portal/context';
import { PortalError } from '@/lib/portal/orders';
import { missingMigration, saveMsl } from '@/lib/portal/msl';
import { saveGoal } from '@/lib/portal/goals';
import { saveBudgetPct } from '@/lib/portal/budget';
import { remindCounterparty } from '@/lib/portal/reminders';

const UUID = /^[0-9a-f-]{36}$/i;
const MIGRATION = 'Нужна миграция 0018_prototype_modules.sql: выполните её в Supabase SQL Editor';

async function run(back: string, fn: () => Promise<string>) {
  let msg: string;
  try {
    msg = await fn();
  } catch (e) {
    if (e instanceof PortalError) redirect(backWith(back, 'err', e.message));
    if (missingMigration(e)) redirect(backWith(back, 'err', MIGRATION));
    throw e;
  }
  redirect(backWith(back, 'ok', msg));
}

/** Ранний сигнал → следующий шаг в CRM-карточке клиента (через 2 дня). Записывается и в журнал касаний. */
export async function healthNextStep(form: FormData) {
  const u = await requireManager();
  const sql = db();
  const back = safeBack(form.get('back'), '/manager/reports/health');
  const id = String(form.get('counterparty_id') ?? '');
  const action = String(form.get('action') ?? '').trim().slice(0, 500);
  await run(back, async () => {
    if (!UUID.test(id) || !action) throw new PortalError('Не выбран клиент или действие');
    const [cp] = await sql`select id from counterparties where id = ${id} and tenant_id = ${u.tenant_id} and not deleted and client_since is not null`;
    if (!cp) throw new PortalError('Клиент не найден');
    const due = plusDays(todayKz(), 2);
    await sql`
      insert into crm_accounts (counterparty_id, tenant_id, next_action, next_action_date, updated_by)
      values (${id}, ${u.tenant_id}, ${action}, ${due}, ${u.user_id})
      on conflict (counterparty_id) do update set next_action = excluded.next_action, next_action_date = excluded.next_action_date,
        updated_at = now(), updated_by = excluded.updated_by`;
    await sql`insert into crm_activities (tenant_id, counterparty_id, kind, body, created_by)
              values (${u.tenant_id}, ${id}, 'note', ${`Ранний сигнал → следующий шаг: ${action}`}, ${u.user_id})`;
    revalidatePath('/manager/sales', 'layout');
    revalidatePath('/manager/reports/health');
    return 'Следующий шаг записан в карточку клиента';
  });
}

export async function mslSave(form: FormData) {
  const u = await requireManager();
  const back = safeBack(form.get('back'), '/manager/products/msl');
  await run(back, async () => {
    const n = await saveMsl(db(), u, form);
    revalidatePath('/manager/products/msl');
    revalidatePath('/manager/reports/health');
    return n ? `Список сохранён: ${n} SKU` : 'Список очищен';
  });
}

export async function goalSave(form: FormData) {
  const u = await requireManager();
  const back = safeBack(form.get('back'), '/manager/sales/goals');
  await run(back, async () => {
    await saveGoal(db(), u, form);
    revalidatePath('/manager/sales/goals');
    return 'Цель квартала сохранена';
  });
}

export async function budgetSave(form: FormData) {
  const u = await requireManager();
  const back = safeBack(form.get('back'), '/manager/marketing/budget');
  await run(back, async () => {
    const msg = await saveBudgetPct(db(), u, form);
    revalidatePath('/manager/marketing/budget');
    return msg;
  });
}

/** Ручное напоминание клиенту об оплате (письмо на почту его сотрудников). */
export async function paymentRemind(form: FormData) {
  const u = await requireManager();
  const back = safeBack(form.get('back'), '/manager/finance/calendar');
  const id = String(form.get('counterparty_id') ?? '');
  await run(back, async () => {
    if (!UUID.test(id)) throw new PortalError('Клиент не найден');
    const r = await remindCounterparty(db(), u.tenant_id, id, u.user_id);
    revalidatePath('/manager/finance/calendar');
    return r;
  });
}
