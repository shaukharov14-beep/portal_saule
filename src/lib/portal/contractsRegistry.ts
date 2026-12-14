import type { Sql } from '../db';
import { fmtDate, fmtDateTime } from '../money';
import { buildXlsx, type XCell } from '../xlsxWrite';
import { CONTRACT_STATUS } from './contracts';

/** Дата момента по Алматы (ДД.ММ.ГГГГ). */
const kzDate = (d: Date | string | null | undefined) => (d ? fmtDateTime(d).slice(0, 10) : '');
const kzDateTime = (d: Date | string | null | undefined) => (d ? fmtDateTime(d).replace(',', '') : '');
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

const SOURCE_1C = (guid: string) =>
  guid.startsWith('portal:') ? 'договор портала (условия)' : guid.startsWith('manual:') ? 'внесён вручную' : '1С';

/** Номер договора для сравнения с номером в загруженном файле: без «№», пробелов и регистра. */
const normNo = (s: unknown) => String(s ?? '').toLowerCase().replace(/№|\s/g, '');

/**
 * Реестр всех договоров одним файлом .xlsx: договоры с условиями (из 1С и заведённые на портале)
 * и договоры, составленные и подписанные на портале. Ссылки ведут на портал (нужен вход):
 * «Договор на портале» — печатная форма договора портала (печать/PDF), «Файл договора» —
 * загруженный в карточку контрагента файл договора (категория «Договор» или «Доп. соглашение») с тем же номером.
 */
export async function contractsRegistryXlsx(sql: Sql, tenantId: string, origin: string): Promise<Buffer> {
  const terms = await sql`
    select ct.counterparty_id, ct.guid_1c, ct.number, ct.contract_date, ct.currency, ct.payment_delay_days, ct.credit_limit,
           ct.active, ct.incoterms, ct.delivery_point, pt.name as price_type,
           cp.name as counterparty, cp.bin, cp.client_since
    from contracts ct
    join counterparties cp on cp.id = ct.counterparty_id
    left join price_types pt on pt.id = ct.price_type_id
    where ct.tenant_id = ${tenantId} and cp.deleted = false
    order by cp.name, ct.contract_date nulls last, ct.number`;
  const drafts = await sql`
    select d.counterparty_id, d.number, d.title, d.status, d.created_at, d.payment_terms, d.delivery_terms, d.cancel_reason,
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
  const files = await sql`
    select cf.counterparty_id, cf.file_id, cf.category, cf.doc_number, f.name
    from counterparty_files cf join files f on f.id = cf.file_id
    where cf.tenant_id = ${tenantId} and cf.deleted_at is null and cf.category in ('contract', 'supplement')
    order by cf.created_at desc`;

  // Файл договора: по номеру; если у контрагента один договор и один файл «Договор» без номера — этот файл.
  const byNo = new Map<string, { file_id: string; name: string }>();
  const unnumbered = new Map<string, { file_id: string; name: string }[]>();
  for (const f of files) {
    const no = normNo(f.doc_number);
    if (no) { const k = `${f.counterparty_id}|${no}`; if (!byNo.has(k)) byNo.set(k, f as never); }
    else if (f.category === 'contract') unnumbered.set(f.counterparty_id, [...(unnumbered.get(f.counterparty_id) ?? []), f as never]);
  }
  const contractsPerCp = new Map<string, number>();
  for (const r of [...terms, ...drafts]) contractsPerCp.set(r.counterparty_id, (contractsPerCp.get(r.counterparty_id) ?? 0) + 1);
  const fileLink = (cpId: string, number: unknown): XCell => {
    let f = byNo.get(`${cpId}|${normNo(number)}`);
    const loose = unnumbered.get(cpId);
    if (!f && contractsPerCp.get(cpId) === 1 && loose?.length === 1) f = loose[0];
    if (!f) return '';
    const isPdf = /\.pdf$/i.test(f.name);
    return { text: isPdf ? 'PDF' : 'Файл', url: `${origin}/files/${f.file_id}` };
  };

  const head = ['Контрагент', 'БИН', 'Клиент/кандидат', 'Вид', 'Номер', 'Дата', 'Состояние', 'Договор на портале', 'Файл договора',
    'Валюта', 'Тип цен', 'Отсрочка, дн.', 'Кредитный лимит', 'Инкотермс', 'Пункт поставки', 'Наименование', 'Составил',
    'Подписал клиент', 'Подписан клиентом', 'Подписал от фабрики', 'Подписан фабрикой', 'Оригинал получен',
    'Условия оплаты', 'Условия доставки', 'Причина отмены'];
  const widths = [34, 15, 10, 22, 18, 11, 20, 12, 10, 7, 18, 9, 15, 12, 16, 22, 20, 20, 17, 20, 17, 11, 40, 40, 24];
  const who = (r: Record<string, unknown>) => (r.client_since ? 'клиент' : 'кандидат');

  const rows: { key: string; cells: XCell[] }[] = [
    ...terms.map((r) => ({
      key: String(r.counterparty),
      cells: [r.counterparty, r.bin, who(r), SOURCE_1C(String(r.guid_1c)), r.number,
        r.contract_date ? fmtDate(r.contract_date) : '', r.active ? 'действует' : 'закрыт', '', fileLink(r.counterparty_id, r.number),
        r.currency, r.price_type, num(r.payment_delay_days), r.credit_limit === null ? 'не установлен' : num(r.credit_limit),
        r.incoterms, r.delivery_point],
    })),
    ...drafts.map((r) => ({
      key: String(r.counterparty),
      cells: [r.counterparty, r.bin, who(r), 'подписание на портале', r.number, kzDate(r.created_at),
        CONTRACT_STATUS[r.status]?.label ?? r.status,
        { text: 'Открыть', url: `${origin}/contract/${encodeURIComponent(r.number)}` }, fileLink(r.counterparty_id, r.number),
        '', '', null, null, '', '', r.title, r.author,
        r.client_signer, kzDateTime(r.client_signed_at), r.factory_signer, kzDateTime(r.factory_signed_at),
        kzDate(r.original_received_at), r.payment_terms, r.delivery_terms, r.cancel_reason],
    })),
  ];
  // Договоры одного контрагента — рядом.
  rows.sort((a, b) => a.key.localeCompare(b.key, 'ru'));
  return buildXlsx('Реестр договоров', head, rows.map((r) => r.cells), widths);
}
