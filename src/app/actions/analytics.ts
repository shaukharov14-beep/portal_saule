'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { backWith, safeBack } from '@/lib/portal/context';
import { PortalError } from '@/lib/portal/orders';
import {
  addExpense, clearHistoryYear, importCosts, importHistory, removeExpense, saveSettings, setExpenseStatus, type ImportResult,
} from '@/lib/portal/analytics';

async function run(back: string, fn: () => Promise<string>) {
  let ok: string;
  try {
    ok = await fn();
  } catch (e) {
    if (e instanceof PortalError) redirect(backWith(back, 'err', e.message));
    throw e;
  }
  revalidatePath('/manager', 'layout');
  redirect(backWith(back, 'ok', ok));
}

function report(r: ImportResult, what: string) {
  const head = `Загружено: ${r.saved} ${what}.`;
  if (!r.skipped.length) return head;
  const more = r.skipped.length > 8 ? ` …и ещё ${r.skipped.length - 8}` : '';
  return `${head} Пропущено ${r.skipped.length}: ${r.skipped.slice(0, 8).join('; ')}${more}`;
}

export async function uploadCosts(form: FormData) {
  const u = await requireManager();
  await run('/manager/costs', async () => report(await importCosts(db(), u, form), 'позиций'));
}

export async function uploadHistory(form: FormData) {
  const u = await requireManager();
  await run('/manager/history', async () => report(await importHistory(db(), u, form), 'строк «контрагент × месяц»'));
}

export async function clearHistory(form: FormData) {
  const u = await requireManager();
  const year = Number(form.get('year'));
  await run('/manager/history', async () => { await clearHistoryYear(db(), u, year); return `История за ${year} год удалена`; });
}

export async function updateAnalyticsSettings(form: FormData) {
  const u = await requireManager();
  await run(safeBack(form.get('back'), '/manager/history'), async () => { await saveSettings(db(), u, form); return 'Настройки сохранены'; });
}

export async function createExpense(form: FormData) {
  const u = await requireManager();
  await run(safeBack(form.get('back'), '/manager/marketing'), async () => { await addExpense(db(), u, form); return 'Затраты добавлены'; });
}

export async function changeExpenseStatus(form: FormData) {
  const u = await requireManager();
  await run(safeBack(form.get('back'), '/manager/marketing'), async () => {
    await setExpenseStatus(db(), u, String(form.get('id') ?? ''), String(form.get('status') ?? ''));
    return 'Статус изменён';
  });
}

export async function deleteExpense(form: FormData) {
  const u = await requireManager();
  await run(safeBack(form.get('back'), '/manager/marketing'), async () => {
    await removeExpense(db(), u, String(form.get('id') ?? ''));
    return 'Запись удалена';
  });
}
