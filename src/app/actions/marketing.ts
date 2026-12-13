'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireUser, type User } from '@/lib/auth';
import { db } from '@/lib/db';
import { backWith } from '@/lib/portal/context';
import { PortalError } from '@/lib/portal/orders';
import {
  acceptAgreement, cancelAgreement, commentAgreement, counterAgreement, createAgreement, decideReport, rejectAgreement,
  submitReport,
} from '@/lib/portal/marketing';

const base = (u: User) => (u.role === 'client' ? '/agreements' : '/manager/agreements');

async function step(form: FormData, run: (u: User, number: string, comment: string) => Promise<void>, ok: string) {
  const u = await requireUser();
  const number = String(form.get('number') ?? '');
  const back = `${base(u)}/${encodeURIComponent(number)}`;
  try {
    await run(u, number, String(form.get('comment') ?? '').slice(0, 1000));
  } catch (e) {
    if (e instanceof PortalError) redirect(backWith(back, 'err', e.message));
    throw e;
  }
  revalidatePath('/', 'layout');
  redirect(backWith(back, 'ok', ok));
}

export async function newAgreement(form: FormData) {
  const u = await requireUser();
  const cp = u.role === 'client' ? u.counterparty_id! : String(form.get('counterparty_id') ?? '');
  const back = `${base(u)}/new?kind=${encodeURIComponent(String(form.get('kind') ?? ''))}${u.role === 'client' ? '' : `&cp=${cp}`}`;
  let number: string;
  try {
    if (!/^[0-9a-f-]{36}$/i.test(cp)) throw new PortalError('Выберите контрагента');
    number = await createAgreement(db(), u, cp, form);
  } catch (e) {
    if (e instanceof PortalError) redirect(backWith(back, 'err', e.message));
    throw e;
  }
  revalidatePath('/', 'layout');
  redirect(backWith(`${base(u)}/${encodeURIComponent(number)}`, 'ok',
    u.role === 'client' ? 'Соглашение отправлено фабрике на согласование' : 'Соглашение отправлено клиенту на согласование'));
}

export async function agreementAccept(form: FormData) {
  await step(form, (u, n, c) => acceptAgreement(db(), u, n, c.trim() || null), 'Условия приняты');
}
export async function agreementReject(form: FormData) {
  await step(form, (u, n, c) => rejectAgreement(db(), u, n, c), 'Соглашение отклонено');
}
export async function agreementCounter(form: FormData) {
  await step(form, (u, n) => counterAgreement(db(), u, n, form), 'Встречное предложение отправлено');
}
export async function agreementCancel(form: FormData) {
  await step(form, (u, n, c) => cancelAgreement(db(), u, n, c, String(form.get('from') ?? '') || null), 'Соглашение отменено');
}
export async function agreementComment(form: FormData) {
  await step(form, (u, n, c) => commentAgreement(db(), u, n, c), 'Комментарий добавлен');
}
export async function agreementReport(form: FormData) {
  await step(form, (u, n) => {
    if (u.role !== 'client') throw new PortalError('Отчёт отправляет клиент');
    return submitReport(db(), u, n, form);
  }, 'Отчёт отправлен фабрике на проверку');
}
export async function agreementDecide(form: FormData) {
  await step(form, (u, n) => {
    if (u.role === 'client') throw new PortalError('Отчёт проверяет фабрика');
    return decideReport(db(), u, n, String(form.get('report_id') ?? ''), form.get('accept') === '1', String(form.get('decision') ?? '').slice(0, 500));
  }, 'Решение по отчёту записано');
}
