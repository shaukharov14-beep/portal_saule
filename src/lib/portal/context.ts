import { cookies } from 'next/headers';
import { cache } from 'react';
import { requireClient } from '../auth';
import { db } from '../db';
import { clientContracts } from './catalog';

export const CONTRACT_COOKIE = 'portal_contract';

/** Контрагент, его действующие договоры и выбранный договор (из cookie, иначе первый). */
export const clientContext = cache(async () => {
  const user = await requireClient();
  const sql = db();
  const contracts = await clientContracts(sql, user.tenant_id, user.counterparty_id);
  const chosen = (await cookies()).get(CONTRACT_COOKIE)?.value;
  const contract = contracts.find((c) => c.id === chosen) ?? contracts[0] ?? null;
  return { user, sql, contracts, contract };
});

export function backWith(path: string, kind: 'ok' | 'err', text: string) {
  const u = new URL(path, 'http://x');
  u.searchParams.delete('ok');
  u.searchParams.delete('err');
  u.searchParams.set(kind, text);
  return u.pathname + u.search;
}

/** Только внутренние пути: защита от подмены адреса возврата. */
export function safeBack(raw: FormDataEntryValue | null, fallback: string) {
  const s = typeof raw === 'string' ? raw : '';
  return s.startsWith('/') && !s.startsWith('//') ? s : fallback;
}
