'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { backWith, safeBack } from '@/lib/portal/context';
import { PortalError } from '@/lib/portal/orders';
import { deleteCandidate, importCandidates, resetWeights, saveCandidate, saveWeights } from '@/lib/portal/scoring';

const LIST = '/manager/sales/candidates';

async function run(back: string, fn: () => Promise<string | { ok: string; to: string }>) {
  let res: string | { ok: string; to: string };
  try {
    res = await fn();
  } catch (e) {
    if (e instanceof PortalError) redirect(backWith(back, 'err', e.message));
    throw e;
  }
  revalidatePath('/manager', 'layout');
  if (typeof res === 'string') redirect(backWith(back, 'ok', res));
  redirect(backWith(res.to, 'ok', res.ok));
}

export async function candidateSave(form: FormData) {
  const u = await requireManager();
  const isNew = !String(form.get('id') ?? '');
  await run(safeBack(form.get('back'), LIST), async () => {
    const id = await saveCandidate(db(), u, form);
    return { ok: isNew ? 'Кандидат добавлен' : 'Анкета сохранена', to: `${LIST}/${id}` };
  });
}

export async function candidateDelete(form: FormData) {
  const u = await requireManager();
  await run(LIST, async () => { await deleteCandidate(db(), u, String(form.get('id') ?? '')); return 'Кандидат удалён'; });
}

export async function candidatesImport(form: FormData) {
  const u = await requireManager();
  await run(LIST, async () => {
    const r = await importCandidates(db(), u, form);
    const head = `Загружено: новых ${r.created}, обновлено ${r.updated}.`;
    if (!r.skipped.length) return head;
    return `${head} Пропущено ${r.skipped.length}: ${r.skipped.slice(0, 8).join('; ')}`;
  });
}

export async function scoringWeightsSave(form: FormData) {
  const u = await requireManager();
  await run(`${LIST}/settings`, async () => {
    if (form.get('reset') === '1') { await resetWeights(db(), u); return 'Восстановлены веса из шаблона'; }
    await saveWeights(db(), u, form);
    return 'Веса сохранены — баллы пересчитаны';
  });
}
