'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireClient } from '@/lib/auth';
import { db } from '@/lib/db';
import { backWith, safeBack } from '@/lib/portal/context';
import { PortalError } from '@/lib/portal/orders';
import { addCounterpartyFile, removeCounterpartyFile, saveBusinessProfile, saveCompanyProfile, saveContact } from '@/lib/portal/profile';

async function run(back: string, ok: string, fn: () => Promise<void>) {
  try {
    await fn();
  } catch (e) {
    if (e instanceof PortalError) redirect(backWith(back, 'err', e.message));
    throw e;
  }
  revalidatePath('/', 'layout');
  redirect(backWith(back, 'ok', ok));
}

export async function saveCompany(form: FormData) {
  const user = await requireClient();
  await run('/profile', 'Анкета сохранена', () => saveCompanyProfile(db(), user, user.counterparty_id, form));
}

export async function saveBusiness(form: FormData) {
  const user = await requireClient();
  await run('/profile/business', 'Анкета бизнеса сохранена', () => saveBusinessProfile(db(), user, user.counterparty_id, form));
}

export async function saveMyContact(form: FormData) {
  const user = await requireClient();
  await run('/profile/me', 'Контакты сохранены', () => saveContact(db(), user, form));
}

export async function uploadMyFile(form: FormData) {
  const user = await requireClient();
  await run('/profile/files', 'Файл загружен', () => addCounterpartyFile(db(), user, user.counterparty_id, form));
}

export async function removeMyFile(form: FormData) {
  const user = await requireClient();
  // Контрагент удаляет только то, что загрузил сам; договоры от фабрики остаются.
  await run(safeBack(form.get('back'), '/profile/files'), 'Файл удалён',
    () => removeCounterpartyFile(db(), user, user.counterparty_id, String(form.get('id') ?? ''), true));
}
