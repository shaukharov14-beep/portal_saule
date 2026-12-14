import type { Sql } from '../db';
import { fmtDate, fmtDateTime } from '../money';
import { CONTRACT_STATUS } from './contracts';
import { csvCell, decimal } from './manual';

/** Дата момента по Алматы (ДД.ММ.ГГГГ). */
const kzDate = (d: Date | string | null | undefined) => (d ? fmtDateTime(d).slice(0, 10) : '');
const kzDateTime = (d: Date | string | null | undefined) => (d ? fmtDateTime(d).replace(',', '') : '');

/** Значение, которое Excel иначе превратит в число или дату (БИН с нулями, номер «1/2026»): ячейка ="…". */
class AsText { constructor(readonly s: string) {} }
const asText = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /^[\d\s./-]+$/.test(s) ? new AsText(s) : s;
};
const cell = (v: unknown) => (v instanceof AsText ? `"=""${v.s}"""` : csvCell(v));

const SOURCE_1C = (guid: string) =>
  guid.startsWith('portal:') ? 'договор портала (условия)' : guid.startsWith('manual:') ? 'внесён вручную' : '1С';

/**
 * Реестр всех договоров одним файлом (CSV для Excel: «;», UTF-8 с BOM):
 * договоры с условиями (из 1С и заведённые на портале) и договоры, составленные и подписанные на портале.
 */
export async function contractsRegistryCsv(sql: Sql, tenantId: string): Promise<string> {
  const terms = await sql`
    select ct.guid_1c, ct.number, ct.contract_date, ct.currency, ct.payment_delay_days, ct.credit_limit, ct.active,
           ct.incoterms, ct.delivery_point, ct.updated_at, pt.name as price_type,
           cp.name as counterparty, cp.bin, cp.client_since
    from contracts ct
    join counterparties cp on cp.id = ct.counterparty_id
    left join price_types pt on pt.id = ct.price_type_id
    where ct.tenant_id = ${tenantId} and cp.deleted = false
    order by cp.name, ct.contract_date nulls last, ct.number`;
  const drafts = await sql`
    select d.number, d.title, d.status, d.created_at, d.payment_terms, d.delivery_terms, d.cancel_reason,
           d.client_signed_at, d.factory_signed_at, d.original_received_at,
           cs.full_name as client_signer, fs.full_name as factory_signer, au.full_name as author,
           cp.name as counterparty, cp.bin, cp.client_since
    from contract_drafts d
    join counterparties cp on cp.id = d.counterparty_id
    left join profiles cs on cs.user_id = d.client_signed_by
    left join profiles fs on fs.user_id = d.factory_signed_by
    left join profiles au on au.user_id = d.created_by
    where d.tenant_id = ${tenantId} and cp.deleted = false
    order by cp.name, d.created_at`;

  const head = ['Контрагент', 'БИН', 'Клиент/кандидат', 'Вид', 'Номер', 'Дата', 'Состояние', 'Валюта', 'Тип цен',
    'Отсрочка, дн.', 'Кредитный лимит', 'Инкотермс', 'Пункт поставки', 'Наименование', 'Составил',
    'Подписал клиент', 'Подписан клиентом', 'Подписал от фабрики', 'Подписан фабрикой', 'Оригинал получен',
    'Условия оплаты', 'Условия доставки', 'Причина отмены'];
  const who = (r: Record<string, unknown>) => (r.client_since ? 'клиент' : 'кандидат');

  const rows: { key: string; cells: unknown[] }[] = [
    ...terms.map((r) => ({
      key: String(r.counterparty),
      cells: [r.counterparty, asText(r.bin), who(r), SOURCE_1C(String(r.guid_1c)), asText(r.number),
        r.contract_date ? fmtDate(r.contract_date) : '', r.active ? 'действует' : 'закрыт', r.currency, r.price_type,
        r.payment_delay_days, r.credit_limit === null ? 'не установлен' : decimal(r.credit_limit), r.incoterms, r.delivery_point,
        '', '', '', '', '', '', '', '', '', ''],
    })),
    ...drafts.map((r) => ({
      key: String(r.counterparty),
      cells: [r.counterparty, asText(r.bin), who(r), 'подписание на портале', asText(r.number), kzDate(r.created_at),
        CONTRACT_STATUS[r.status]?.label ?? r.status, '', '', '', '', '', '', r.title, r.author,
        r.client_signer, kzDateTime(r.client_signed_at), r.factory_signer, kzDateTime(r.factory_signed_at),
        kzDate(r.original_received_at), r.payment_terms, r.delivery_terms, r.cancel_reason],
    })),
  ];
  // Договоры одного контрагента — рядом.
  rows.sort((a, b) => a.key.localeCompare(b.key, 'ru'));
  return '﻿' + [head.join(';'), ...rows.map((r) => r.cells.map(cell).join(';'))].join('\r\n') + '\r\n';
}
