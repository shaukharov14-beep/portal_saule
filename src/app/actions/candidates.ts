'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { backWith, safeBack } from '@/lib/portal/context';
import { PortalError } from '@/lib/portal/orders';
import { importCandidates, resetWeights, saveWeights } from '@/lib/portal/scoring';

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

/** Удалить кандидата (контрагент портала без договора и без кода 1С). Клиенты не удаляются. */
export async function candidateDelete(form: FormData) {
  const u = await requireManager();
  const id = String(form.get('id') ?? '');
  await run(`/manager/sales/client/${id}/profile`, async () => {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new PortalError('Кандидат не найден');
    const rows = await db()`
      update counterparties set deleted = true, updated_at = now()
      where id = ${id} and tenant_id = ${u.tenant_id} and source = 'portal' and guid_1c is null and client_since is null
      returning id`;
    if (!rows.length) throw new PortalError('Удалить можно только кандидата — клиента переведите на этап «Пауза»');
    return { ok: 'Кандидат удалён', to: LIST };
  });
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
