// Новые клиенты портала → 1С. Контрагент заводится на портале (кандидат), после подписания договора на портале
// становится клиентом, и 1С забирает его: создаёт у себя контрагента и договор и сообщает свой GUID.
import { z } from 'zod';
import type { Sql, Tx } from '../db';
import { ExchangeError, guid } from './http';

const PENDING_LIMIT = 100;
const UUID = /^[0-9a-f-]{36}$/i;
const iso = (d: unknown) => (d ? (d instanceof Date ? d.toISOString() : String(d)) : null);

/** Клиенты портала без GUID 1С и без ошибки обмена: реквизиты из анкеты и подписанный договор. */
export async function pendingCounterparties(sql: Sql, tenantId: string) {
  const rows = await sql`
    select cp.id, cp.name, cp.country, cp.client_since,
           coalesce(nullif(p.bin, ''), cp.bin) as bin,
           p.legal_name, p.vat_certificate, p.legal_address, p.actual_address, p.company_phone, p.company_email, p.website,
           p.bank_name, p.bank_bik, p.bank_account, p.kbe, p.founder_name, p.director_name, p.director_position, p.director_basis,
           d.number as contract_number, d.title as contract_title, d.factory_signed_at, d.payment_terms, d.delivery_terms,
           mgr.guid_1c as manager_guid
    from counterparties cp
    left join counterparty_profiles p on p.counterparty_id = cp.id
    left join crm_accounts a on a.counterparty_id = cp.id
    left join profiles mgr on mgr.user_id = a.owner_user_id
    left join lateral (
      select number, title, factory_signed_at, payment_terms, delivery_terms from contract_drafts x
      where x.counterparty_id = cp.id and x.status = 'signed' order by x.factory_signed_at desc limit 1
    ) d on true
    where cp.tenant_id = ${tenantId} and cp.guid_1c is null and cp.client_since is not null
      and cp.onec_error is null and not cp.deleted
    order by cp.client_since
    limit ${PENDING_LIMIT}`;
  return rows.map((r) => ({
    portal_id: r.id,
    name: r.name,
    legal_name: r.legal_name ?? null,
    bin: r.bin ?? null,
    country: r.country ?? null,
    vat_certificate: r.vat_certificate ?? null,
    legal_address: r.legal_address ?? null,
    actual_address: r.actual_address ?? null,
    phone: r.company_phone ?? null,
    email: r.company_email ?? null,
    website: r.website ?? null,
    bank: { name: r.bank_name ?? null, bik: r.bank_bik ?? null, account: r.bank_account ?? null, kbe: r.kbe ?? null },
    director: { name: r.director_name ?? null, position: r.director_position ?? null, basis: r.director_basis ?? null },
    founder_name: r.founder_name ?? null,
    manager_guid: r.manager_guid ?? null,
    client_since: iso(r.client_since),
    contract: r.contract_number ? {
      number: r.contract_number,
      title: r.contract_title,
      signed_at: iso(r.factory_signed_at),
      payment_terms: r.payment_terms,
      delivery_terms: r.delivery_terms,
    } : null,
  }));
}

async function lockPortalCp(tx: Tx, tenantId: string, id: string) {
  if (!UUID.test(id)) throw new ExchangeError('counterparty_not_found', `Контрагент портала ${id} не найден`, 404);
  const [cp] = await tx`
    select id, guid_1c, client_since from counterparties where id = ${id} and tenant_id = ${tenantId} and not deleted for update`;
  if (!cp) throw new ExchangeError('counterparty_not_found', `Контрагент портала ${id} не найден`, 404);
  return cp as { id: string; guid_1c: string | null; client_since: Date | null };
}

export const createdSchema = z.object({ guid });
export type CreatedIn = z.infer<typeof createdSchema>;

/** 1С создала контрагента: запоминаем GUID. Повтор с тем же GUID безопасен. */
export async function recordCreated(tx: Tx, tenantId: string, id: string, body: CreatedIn) {
  const cp = await lockPortalCp(tx, tenantId, id);
  if (cp.guid_1c === body.guid) return { status: 'already_linked' as const };
  if (cp.guid_1c) throw new ExchangeError('already_linked', `Контрагент уже связан с GUID ${cp.guid_1c}`, 409);
  if (!cp.client_since) throw new ExchangeError('not_a_client', 'Контрагент ещё кандидат: договор на портале не подписан', 409);
  const [other] = await tx`select name from counterparties where tenant_id = ${tenantId} and guid_1c = ${body.guid}`;
  if (other) throw new ExchangeError('guid_taken', `GUID ${body.guid} уже у контрагента «${other.name}» на портале`, 409);
  await tx`update counterparties set guid_1c = ${body.guid}, onec_error = null, updated_at = now() where id = ${cp.id}`;
  return { status: 'linked' as const };
}

export const cpErrorSchema = z.object({
  code: z.string().trim().min(1).max(64),
  message: z.string().trim().min(1).max(2000),
});
export type CpErrorIn = z.infer<typeof cpErrorSchema>;

/** 1С не смогла создать контрагента: он уходит из pending, пока менеджер не исправит и не повторит. */
export async function recordCpError(tx: Tx, tenantId: string, id: string, err: CpErrorIn) {
  const cp = await lockPortalCp(tx, tenantId, id);
  if (cp.guid_1c) throw new ExchangeError('already_linked', 'Контрагент уже создан в 1С', 409);
  await tx`update counterparties set onec_error = ${`[${err.code}] ${err.message}`}, updated_at = now() where id = ${cp.id}`;
}
