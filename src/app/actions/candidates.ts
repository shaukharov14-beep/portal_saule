'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { backWith, safeBack } from '@/lib/portal/context';
import { PortalError } from '@/lib/portal/orders';
import { mergeCandidate, resetWeights, saveWeights } from '@/lib/portal/scoring';

const LIST = '/manager/sales';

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
    if (!rows.length) throw new PortalError('Удалить можно только кандидата — клиента удаляют на вкладке «Документы и доступ»');
    await db()`insert into crm_activities (tenant_id, counterparty_id, kind, body, created_by)
               values (${u.tenant_id}, ${id}, 'stage', 'Контрагент удалён', ${u.user_id})`;
    return { ok: 'Кандидат удалён', to: LIST };
  });
}

export async function candidateMerge(form: FormData) {
  const u = await requireManager();
  const id = String(form.get('id') ?? '');
  const client = String(form.get('client') ?? '');
  await run(`/manager/sales/client/${id}/profile`, async () => {
    if (!/^[0-9a-f-]{36}$/i.test(id) || !/^[0-9a-f-]{36}$/i.test(client)) throw new PortalError('Выберите клиента');
    const r = await mergeCandidate(db(), u.tenant_id, u.user_id, id, client);
    return { ok: `«${r.candidate}» объединён с клиентом «${r.client}»`, to: `/manager/sales/client/${client}/profile` };
  });
}

export async function scoringWeightsSave(form: FormData) {
  const u = await requireManager();
  await run('/manager/sales/scoring', async () => {
    if (form.get('reset') === '1') { await resetWeights(db(), u); return 'Восстановлены веса из шаблона'; }
    await saveWeights(db(), u, form);
    return 'Веса сохранены — баллы пересчитаны';
  });
}
