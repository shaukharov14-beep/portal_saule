'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireManager } from '@/lib/auth';
import { db, type Sql } from '@/lib/db';
import { backWith } from '@/lib/portal/context';
import { ACTIVITY_KINDS, ALL_STAGES, deleteCounterparty, isCandidateStage, restoreCounterparty, parseMonth, STAGE_LABEL, type Stage } from '@/lib/portal/crm';
import { PortalError } from '@/lib/portal/orders';
import { parseBusiness } from '@/lib/portal/profile';
import { toCents } from '@/lib/money';
import { copyPlans, savePlans } from '@/lib/portal/plans';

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
  const [old] = await sql`
    select a.stage, cp.client_since is not null as is_client from counterparties cp
    left join crm_accounts a on a.counterparty_id = cp.id where cp.id = ${id}`;
  // Граница кандидат/клиент — только подписанный договор, не перетаскивание.
  if (old.is_client && isCandidateStage(stage)) throw new PortalError('Клиент с подписанным договором не возвращается в кандидаты — используйте «Пауза» или «Риск»');
  if (!old.is_client && !isCandidateStage(stage)) throw new PortalError('Кандидат станет клиентом, когда фабрика подпишет с ним договор (карточка → Документы и доступ)');
  const from = old.stage ?? (old.is_client ? 'active' : 'lead');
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
  if (!(ALL_STAGES as readonly string[]).includes(stage)) return { ok: false, error: 'Неизвестный этап' };
  if (!(await counterparty(sql, u.tenant_id, counterpartyId))) return { ok: false, error: 'Контрагент не найден' };
  try {
    await changeStage(sql, u.tenant_id, u.user_id, counterpartyId, stage as Stage);
  } catch (e) {
    if (e instanceof PortalError) return { ok: false, error: e.message };
    throw e;
  }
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
  if (!(ALL_STAGES as readonly string[]).includes(stage)) redirect(backWith(back, 'err', 'Неизвестный этап'));
  const ownerId = String(form.get('owner_user_id') ?? '') || null;
  if (ownerId) {
    const [o] = await sql`select 1 from profiles where user_id = ${ownerId} and tenant_id = ${u.tenant_id} and role in ('manager', 'admin')`;
    if (!o) redirect(backWith(back, 'err', 'Ответственный не найден'));
  }
  const nextDate = String(form.get('next_action_date') ?? '');
  if (nextDate && !/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) redirect(backWith(back, 'err', 'Дата указана с ошибкой'));
  const nextAction = text(form, 'next_action');
  if (nextDate && !nextAction) redirect(backWith(back, 'err', 'Укажите, что нужно сделать к этой дате'));

  try {
    await changeStage(sql, u.tenant_id, u.user_id, id, stage as Stage);
  } catch (e) {
    if (e instanceof PortalError) redirect(backWith(back, 'err', e.message));
    throw e;
  }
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

/** Новый кандидат: контрагент портала без кода 1С, этап «Новый кандидат». Дальше — анкета и оценка в карточке. */
export async function crmCreateCandidate(form: FormData) {
  const u = await requireManager();
  const sql = db();
  const back = '/manager/sales/new';
  const name = text(form, 'name', 200);
  const city = text(form, 'territory', 200);
  if (!name) redirect(backWith(back, 'err', 'Укажите название дистрибьютора'));
  if (!city) redirect(backWith(back, 'err', 'Укажите город'));
  let business;
  try { business = parseBusiness(form); } catch (e) {
    if (e instanceof PortalError) redirect(backWith(back, 'err', e.message));
    throw e;
  }
  const [dup] = await sql`
    select cp.id from counterparties cp left join crm_accounts a on a.counterparty_id = cp.id
    where cp.tenant_id = ${u.tenant_id} and not cp.deleted and lower(cp.name) = lower(${name}) and lower(coalesce(a.territory, '')) = lower(${city})`;
  if (dup) redirect(backWith(`/manager/sales/client/${dup.id}`, 'err', `«${name}» в городе ${city} уже есть — открыта его карточка`));
  const [cp] = await sql`
    insert into counterparties (tenant_id, name, source, client_since) values (${u.tenant_id}, ${name}, 'portal', null) returning id`;
  await sql`
    insert into crm_accounts (counterparty_id, tenant_id, stage, territory, owner_user_id, contacts, notes, updated_by)
    values (${cp.id}, ${u.tenant_id}, 'lead', ${city}, ${u.user_id}, ${text(form, 'contacts', 1000)}, ${text(form, 'notes', 3000)}, ${u.user_id})`;
  await sql`insert into crm_activities (tenant_id, counterparty_id, kind, body, created_by)
            values (${u.tenant_id}, ${cp.id}, 'stage', 'Кандидат добавлен', ${u.user_id})`;
  // Анкета, заполненная при создании, сразу даёт балл оценки — отдельной загрузки рейтинга нет.
  const filled = Object.keys(business).length > 0;
  if (filled) {
    await sql`
      insert into counterparty_profiles (counterparty_id, tenant_id, business, updated_by)
      values (${cp.id}, ${u.tenant_id}, ${sql.json(business)}, ${u.user_id})`;
  }
  revalidatePath('/manager', 'layout');
  redirect(backWith(`/manager/sales/client/${cp.id}/profile`, 'ok', filled ? 'Кандидат добавлен — балл посчитан по анкете' : 'Кандидат добавлен — заполните анкету, балл посчитается сам'));
}

/** Анкета оценки (параметры 1–9), контакты и заметки (10–11). Менеджер правит у кандидата и у клиента. */
export async function crmSaveProfile(form: FormData) {
  const u = await requireManager();
  const sql = db();
  const id = String(form.get('counterparty_id') ?? '');
  if (!(await counterparty(sql, u.tenant_id, id))) redirect('/manager/sales');
  const back = `${cardPath(id)}/profile`;
  let business;
  try { business = parseBusiness(form); } catch (e) {
    if (e instanceof PortalError) redirect(backWith(back, 'err', e.message));
    throw e;
  }
  const name = text(form, 'name', 200);
  const [cp] = await sql`select source, guid_1c, client_since from counterparties where id = ${id}`;
  // Название клиента из 1С ведёт 1С; у контрагента портала (ещё без кода 1С) — менеджер.
  if (name && cp.source === 'portal' && !cp.guid_1c) await sql`update counterparties set name = ${name}, updated_at = now() where id = ${id}`;
  await sql`
    insert into counterparty_profiles (counterparty_id, tenant_id, business, updated_by)
    values (${id}, ${u.tenant_id}, ${sql.json(business)}, ${u.user_id})
    on conflict (counterparty_id) do update set business = excluded.business, updated_by = excluded.updated_by, updated_at = now()`;
  await sql`
    insert into crm_accounts (counterparty_id, tenant_id, stage, territory, contacts, notes, updated_by)
    values (${id}, ${u.tenant_id}, ${cp.client_since ? 'active' : 'lead'}, ${text(form, 'territory', 200)}, ${text(form, 'contacts', 1000)}, ${text(form, 'notes', 3000)}, ${u.user_id})
    on conflict (counterparty_id) do update set territory = excluded.territory, contacts = excluded.contacts, notes = excluded.notes,
      updated_at = now(), updated_by = excluded.updated_by`;
  revalidatePath('/manager', 'layout');
  redirect(backWith(back, 'ok', 'Анкета сохранена — балл пересчитан'));
}

/** Повторить передачу нового клиента в 1С после ошибки. */
export async function onecRetryCounterparty(form: FormData) {
  const u = await requireManager();
  const sql = db();
  const id = String(form.get('counterparty_id') ?? '');
  const back = String(form.get('back') ?? '') === 'exchange' ? '/manager/exchange' : `/manager/sales/client/${id}/documents`;
  if (!(await counterparty(sql, u.tenant_id, id))) redirect('/manager/sales');
  await sql`update counterparties set onec_error = null, updated_at = now() where id = ${id} and guid_1c is null`;
  revalidatePath('/manager', 'layout');
  redirect(backWith(back, 'ok', '1С заберёт контрагента при следующем обмене (до 2 минут)'));
}

/** CRM → План и KPI: планы sell-in, АКБ и sell-out на месяц по всем клиентам формы. */
export async function crmPlansSave(form: FormData) {
  const u = await requireManager();
  const month = parseMonth(String(form.get('month') ?? '').slice(0, 7));
  const back = `/manager/sales/plans${month ? `?m=${month.slice(0, 7)}` : ''}`;
  let msg: string;
  try {
    if (form.get('copy') === '1') {
      if (!month) throw new PortalError('Выберите месяц');
      const n = await copyPlans(db(), u, month);
      msg = n ? `Скопированы планы прошлого месяца: ${n}` : 'Копировать нечего: в прошлом месяце планов нет или они уже заведены';
    } else {
      const n = await savePlans(db(), u, form);
      msg = `Планы сохранены (${n})`;
    }
  } catch (e) {
    if (e instanceof PortalError) redirect(backWith(back, 'err', e.message));
    throw e;
  }
  revalidatePath('/manager/sales', 'layout');
  redirect(backWith(back, 'ok', msg));
}

/** Удалить контрагента (клиента или кандидата) — мягко, с возможностью восстановить. */
export async function counterpartyDelete(form: FormData) {
  const u = await requireManager();
  const id = String(form.get('id') ?? '');
  if (!UUID.test(id)) redirect('/manager/sales');
  let name: string;
  try {
    name = await deleteCounterparty(db(), u.tenant_id, u.user_id, id);
  } catch (e) {
    if (e instanceof PortalError) redirect(backWith(`${cardPath(id)}/documents`, 'err', e.message));
    throw e;
  }
  revalidatePath('/manager', 'layout');
  redirect(backWith('/manager/clients?deleted=1', 'ok', `«${name}» удалён. Вернуть — в списке «Удалённые» ниже.`));
}

/** Восстановить удалённого контрагента. */
export async function counterpartyRestore(form: FormData) {
  const u = await requireManager();
  const id = String(form.get('id') ?? '');
  if (!UUID.test(id)) redirect('/manager/clients');
  let name: string;
  try {
    name = await restoreCounterparty(db(), u.tenant_id, u.user_id, id);
  } catch (e) {
    if (e instanceof PortalError) redirect(backWith('/manager/clients?deleted=1', 'err', e.message));
    throw e;
  }
  revalidatePath('/manager', 'layout');
  redirect(backWith(`${cardPath(id)}/documents`, 'ok', `«${name}» восстановлен`));
}
