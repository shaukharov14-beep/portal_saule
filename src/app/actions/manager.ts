'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { normalizeEmail, requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { backWith } from '@/lib/portal/context';
import { confirmOrder, PortalError, rejectOrder, retryExchange } from '@/lib/portal/orders';
import {
  addOrderFile, approvePaymentOrder, parseReadyDate, removeOrderFile, resolveClaim, saveOrderSettings, setReadyDate,
} from '@/lib/portal/orderflow';
import { savePackaging } from '@/lib/portal/products';
import { addCounterpartyFile, removeCounterpartyFile, saveContact } from '@/lib/portal/profile';

async function orderAction(form: FormData, run: (number: string, comment: string) => Promise<void>, ok: string) {
  const number = String(form.get('number') ?? '');
  const comment = String(form.get('comment') ?? '').trim().slice(0, 1000);
  // С дашборда действие возвращает на дашборд; другие адреса не принимаются.
  const back = form.get('back') === '/manager' ? '/manager' : `/manager/orders/${encodeURIComponent(number)}`;
  try {
    await run(number, comment);
  } catch (e) {
    if (e instanceof PortalError) redirect(backWith(back, 'err', e.message));
    throw e;
  }
  revalidatePath('/manager', 'layout');
  redirect(backWith(back, 'ok', ok));
}

export async function managerConfirm(form: FormData) {
  const u = await requireManager();
  await orderAction(form, (n, c) => confirmOrder(db(), u, n, c || null, parseReadyDate(form.get('ready_date'), true)!),
    'Заказ подтверждён, клиент видит дату готовности. Заказ встал в очередь на выгрузку в 1С (до 2 минут).');
}

export async function managerReadyDate(form: FormData) {
  const u = await requireManager();
  await orderAction(form, (n) => setReadyDate(db(), u, n, parseReadyDate(form.get('ready_date'), true)!), 'Дата готовности изменена');
}

export async function managerUploadOrderFile(form: FormData) {
  const u = await requireManager();
  await orderAction(form, (n) => addOrderFile(db(), u, n, form), 'Файл приложен к заказу, клиент его видит');
}

export async function managerRemoveOrderFile(form: FormData) {
  const u = await requireManager();
  await orderAction(form, (n) => removeOrderFile(db(), u, n, String(form.get('id') ?? '')), 'Файл удалён');
}

export async function managerApprovePO(form: FormData) {
  const u = await requireManager();
  const as = form.get('as') === 'accountant' ? 'accountant' : 'manager';
  await orderAction(form, (n) => approvePaymentOrder(db(), u, n, as), 'Согласование записано');
}

export async function managerResolveClaim(form: FormData) {
  const u = await requireManager();
  await orderAction(form, (n, c) => resolveClaim(db(), u, n, c), 'Претензия закрыта, клиент видит решение');
}

export async function managerOrderSettings(form: FormData) {
  const u = await requireManager();
  await runOn('/manager/products', 'Настройка сохранена', () => saveOrderSettings(db(), u, Number(form.get('stock_cover_days'))));
}

export async function managerPackaging(form: FormData) {
  const u = await requireManager();
  const back = String(form.get('back') ?? '/manager/products');
  await runOn(back.startsWith('/manager/products') ? back : '/manager/products', 'Упаковка сохранена', () => savePackaging(db(), u, form));
}

export async function managerReject(form: FormData) {
  const u = await requireManager();
  await orderAction(form, (n, c) => rejectOrder(db(), u, n, c), 'Заказ отклонён, контрагент увидит причину.');
}

export async function managerRetry(form: FormData) {
  const u = await requireManager();
  await orderAction(form, (n) => retryExchange(db(), u, n), 'Ошибка снята, 1С заберёт заказ при следующем обмене.');
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Новый пользователь: сотрудник контрагента (менеджер, админ) или сотрудник фабрики (только админ). */
export async function createUser(form: FormData) {
  const u = await requireManager();
  const sql = db();
  const counterpartyId = String(form.get('counterparty_id') ?? '') || null;
  const back = counterpartyId ? `/manager/clients/${counterpartyId}` : '/manager/team';
  const role = counterpartyId ? 'client' : String(form.get('role') ?? 'manager');
  const email = normalizeEmail(String(form.get('email') ?? ''));
  const fullName = String(form.get('full_name') ?? '').trim();
  const phone = String(form.get('phone') ?? '').trim() || null;
  const clientRole = counterpartyId ? String(form.get('client_role') ?? 'buyer') : null;

  if (!fullName) redirect(backWith(back, 'err', 'Укажите ФИО'));
  if (!EMAIL_RE.test(email)) redirect(backWith(back, 'err', 'Email указан с ошибкой'));
  if (!['client', 'manager', 'admin'].includes(role)) redirect(backWith(back, 'err', 'Неизвестная роль'));
  if (role !== 'client' && u.role !== 'admin') redirect(backWith(back, 'err', 'Сотрудников фабрики добавляет администратор'));
  if (clientRole && !['owner', 'buyer', 'accountant'].includes(clientRole)) redirect(backWith(back, 'err', 'Неизвестная роль'));
  if (counterpartyId) {
    const [cp] = await sql`select id from counterparties where id = ${counterpartyId} and tenant_id = ${u.tenant_id}`;
    if (!cp) redirect(backWith(back, 'err', 'Контрагент не найден'));
  }
  const [dup] = await sql`select full_name from profiles where tenant_id = ${u.tenant_id} and lower(email) = ${email}`;
  if (dup) redirect(backWith(back, 'err', `Email ${email} уже занят: ${dup.full_name}`));

  await sql`
    insert into profiles (tenant_id, role, counterparty_id, client_role, full_name, phone, email)
    values (${u.tenant_id}, ${role}, ${counterpartyId}, ${clientRole}, ${fullName}, ${phone}, ${email})`;
  redirect(backWith(back, 'ok', `${fullName} добавлен(а). Вход — по коду на ${email}.`));
}

export async function setUserActive(form: FormData) {
  const u = await requireManager();
  const sql = db();
  const userId = String(form.get('user_id') ?? '');
  const active = form.get('active') === '1';
  const back = String(form.get('back') ?? '/manager');
  const [target] = await sql`select role from profiles where user_id = ${userId} and tenant_id = ${u.tenant_id}`;
  const safe = back.startsWith('/manager') ? back : '/manager';
  if (!target) redirect(backWith(safe, 'err', 'Пользователь не найден'));
  if (target.role !== 'client' && u.role !== 'admin') redirect(backWith(safe, 'err', 'Сотрудников фабрики меняет администратор'));
  if (userId === u.user_id) redirect(backWith(safe, 'err', 'Нельзя отключить самого себя'));
  await sql`update profiles set active = ${active} where user_id = ${userId}`;
  if (!active) await sql`update sessions set revoked_at = now() where user_id = ${userId} and revoked_at is null`;
  redirect(backWith(safe, 'ok', active ? 'Доступ включён' : 'Доступ отключён, сессии пользователя завершены'));
}

async function managerCounterparty(form: FormData) {
  const u = await requireManager();
  const id = String(form.get('counterparty_id') ?? '');
  const back = `/manager/clients/${id}`;
  if (!/^[0-9a-f-]{36}$/i.test(id)) redirect('/manager/clients');
  const [cp] = await db()`select id from counterparties where id = ${id} and tenant_id = ${u.tenant_id}`;
  if (!cp) redirect('/manager/clients');
  return { u, id, back };
}

async function runOn(back: string, ok: string, fn: () => Promise<void>) {
  try {
    await fn();
  } catch (e) {
    if (e instanceof PortalError) redirect(backWith(back, 'err', e.message));
    throw e;
  }
  revalidatePath('/manager', 'layout');
  redirect(backWith(back, 'ok', ok));
}

export async function managerUploadFile(form: FormData) {
  const { u, id, back } = await managerCounterparty(form);
  await runOn(back, 'Файл загружен, контрагент видит его в профиле', () => addCounterpartyFile(db(), u, id, form));
}

export async function managerRemoveFile(form: FormData) {
  const { u, id, back } = await managerCounterparty(form);
  await runOn(back, 'Файл удалён', () => removeCounterpartyFile(db(), u, id, String(form.get('id') ?? ''), false));
}

/** Личный кабинет сотрудника: ФИО, должность, телефон. Email (логин) меняет администратор. */
export async function saveManagerProfile(form: FormData) {
  const u = await requireManager();
  const back = '/manager/profile';
  try {
    await saveContact(db(), u, form);
  } catch (e) {
    if (e instanceof PortalError) redirect(backWith(back, 'err', e.message));
    throw e;
  }
  revalidatePath('/manager', 'layout');
  redirect(backWith(back, 'ok', 'Профиль сохранён'));
}
