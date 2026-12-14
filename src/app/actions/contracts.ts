'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireManager, requireUser } from '@/lib/auth';
import { db } from '@/lib/db';
import { backWith } from '@/lib/portal/context';
import { cancelDraft, createDraft, markOriginal, saveClientSeal, saveFactory, saveTemplate, signDraft } from '@/lib/portal/contracts';
import { PortalError } from '@/lib/portal/orders';
import { saveFactoryDocs } from '@/lib/portal/shipdocs';

const UUID = /^[0-9a-f-]{36}$/i;

async function run(back: string, fn: () => Promise<unknown>, ok: string, next?: () => string) {
  try {
    await fn();
  } catch (e) {
    if (e instanceof PortalError) redirect(backWith(back, 'err', e.message));
    throw e;
  }
  revalidatePath('/', 'layout');
  redirect(backWith(next ? next() : back, 'ok', ok));
}

export async function contractSettings(form: FormData) {
  const u = await requireManager();
  const back = '/manager/contracts/settings';
  if (form.get('section') === 'template') await run(back, () => saveTemplate(db(), u, form), 'Шаблон договора сохранён. Уже составленные договоры не меняются');
  else if (form.get('section') === 'docs') await run(back, () => saveFactoryDocs(db(), u, form), 'Реквизиты для отгрузочных документов сохранены');
  else await run(back, () => saveFactory(db(), u, form), 'Реквизиты фабрики сохранены');
}

export async function contractCreate(form: FormData) {
  const u = await requireManager();
  const cp = String(form.get('counterparty_id') ?? '');
  const back = form.get('back') === 'list' ? '/manager/contracts' : `/manager/sales/client/${UUID.test(cp) ? cp : ''}/documents`;
  let number = '';
  await run(back, async () => {
    if (!UUID.test(cp)) throw new PortalError('Выберите контрагента');
    number = await createDraft(db(), u, cp, form);
  }, 'Договор составлен. Клиент видит его в «Профиль → Договор» и может подписать', () => `/contract/${encodeURIComponent(number)}`);
}

const contractBack = (form: FormData) => `/contract/${encodeURIComponent(String(form.get('number') ?? ''))}`;

export async function contractSign(form: FormData) {
  const u = await requireUser();
  if (!form.get('agree')) redirect(backWith(contractBack(form), 'err', 'Подтвердите, что прочитали договор и подписываете его'));
  await run(contractBack(form), () => signDraft(db(), u, String(form.get('number') ?? '')),
    u.role === 'client' ? 'Договор подписан. Фабрика подпишет его со своей стороны' : 'Договор подписан обеими сторонами');
}

export async function contractCancel(form: FormData) {
  const u = await requireManager();
  await run(contractBack(form), () => cancelDraft(db(), u, String(form.get('number') ?? ''), String(form.get('comment') ?? '')), 'Договор отменён');
}

export async function contractOriginal(form: FormData) {
  const u = await requireManager();
  await run(contractBack(form), () => markOriginal(db(), u, String(form.get('number') ?? '')), 'Отмечено: оригинал получен');
}

/** Подпись и печать клиента: клиент — в профиле, менеджер — на карточке по присланному скану. */
export async function counterpartySeal(form: FormData) {
  const u = await requireUser();
  const cp = u.role === 'client' ? u.counterparty_id! : String(form.get('counterparty_id') ?? '');
  const back = u.role === 'client' ? '/profile/contract' : `/manager/sales/client/${UUID.test(cp) ? cp : ''}/documents`;
  await run(back, async () => {
    if (!UUID.test(cp)) throw new PortalError('Контрагент не найден');
    await saveClientSeal(db(), u, cp, form);
  }, 'Подпись и печать сохранены');
}
