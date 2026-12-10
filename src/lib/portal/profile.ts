import type { Sql } from '../db';
import { saveUpload, FileError } from '../files';
import { PortalError } from './orders';

/** Поля анкеты компании: порядок = порядок в форме. */
export const COMPANY_SECTIONS: { title: string; fields: { key: string; label: string; hint?: string; wide?: boolean }[] }[] = [
  {
    title: 'Компания',
    fields: [
      { key: 'legal_name', label: 'Полное наименование', hint: 'ТОО «Пример Дистрибьюшн»', wide: true },
      { key: 'bin', label: 'БИН / ИИН / ИНН' },
      { key: 'vat_certificate', label: 'Свидетельство по НДС', hint: 'серия, номер, дата' },
      { key: 'legal_address', label: 'Юридический адрес', wide: true },
      { key: 'actual_address', label: 'Фактический адрес / адрес склада', wide: true },
      { key: 'company_phone', label: 'Телефон компании' },
      { key: 'company_email', label: 'Email компании' },
      { key: 'website', label: 'Сайт' },
    ],
  },
  {
    title: 'Банковские реквизиты',
    fields: [
      { key: 'bank_name', label: 'Банк', wide: true },
      { key: 'bank_bik', label: 'БИК / SWIFT' },
      { key: 'bank_account', label: 'ИИК / IBAN' },
      { key: 'kbe', label: 'КБе' },
    ],
  },
  {
    title: 'Учредитель и руководитель',
    fields: [
      { key: 'founder_name', label: 'ФИО учредителя', hint: 'если несколько — через запятую', wide: true },
      { key: 'director_name', label: 'ФИО первого руководителя' },
      { key: 'director_position', label: 'Должность руководителя', hint: 'Директор' },
      { key: 'director_basis', label: 'Действует на основании', hint: 'Устава' },
    ],
  },
];
export const COMPANY_FIELDS = COMPANY_SECTIONS.flatMap((s) => s.fields.map((f) => f.key));

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const text = (form: FormData, key: string, max = 300) => {
  const v = String(form.get(key) ?? '').replace(/\s+/g, ' ').trim();
  return v ? v.slice(0, max) : null;
};

type Actor = { user_id: string; tenant_id: string };

export async function saveCompanyProfile(sql: Sql, user: Actor, counterpartyId: string, form: FormData) {
  const row: Record<string, string | null> = {};
  for (const k of COMPANY_FIELDS) row[k] = text(form, k, 500);
  if (row.company_email && !EMAIL_RE.test(row.company_email)) throw new PortalError('Email компании указан с ошибкой');
  await sql`
    insert into counterparty_profiles ${sql({ counterparty_id: counterpartyId, tenant_id: user.tenant_id, ...row, updated_by: user.user_id })}
    on conflict (counterparty_id) do update set
      ${sql({ ...row, updated_by: user.user_id })}, updated_at = now()`;
}

export async function saveContact(sql: Sql, user: Actor, form: FormData) {
  const fullName = text(form, 'full_name', 200);
  if (!fullName) throw new PortalError('Укажите ФИО');
  await sql`
    update profiles set full_name = ${fullName}, position = ${text(form, 'position', 200)}, phone = ${text(form, 'phone', 50)}
    where user_id = ${user.user_id} and tenant_id = ${user.tenant_id}`;
}

export async function addCounterpartyFile(sql: Sql, user: Actor, counterpartyId: string, form: FormData) {
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) throw new PortalError('Выберите файл');
  const category = String(form.get('category') ?? '');
  if (!['contract', 'supplement', 'other'].includes(category)) throw new PortalError('Выберите тип документа');
  const title = text(form, 'title', 200) ?? file.name.replace(/\.[^.]+$/, '').slice(0, 200);
  const date = String(form.get('doc_date') ?? '').trim();
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new PortalError('Дата документа указана с ошибкой');
  try {
    await sql.begin(async (tx) => {
      const fileId = await saveUpload(tx, user.tenant_id, file);
      await tx`
        insert into counterparty_files (tenant_id, counterparty_id, file_id, category, title, doc_number, doc_date, uploaded_by)
        values (${user.tenant_id}, ${counterpartyId}, ${fileId}, ${category}, ${title},
                ${text(form, 'doc_number', 100)}, ${date || null}, ${user.user_id})`;
    });
  } catch (e) {
    if (e instanceof FileError) throw new PortalError(e.message);
    throw e;
  }
}

/** Удаление скрывает запись; сам файл остаётся в базе/на диске (история и бэкап). */
export async function removeCounterpartyFile(sql: Sql, user: Actor, counterpartyId: string, id: string, onlyOwn: boolean) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new PortalError('Файл не найден');
  const rows = await sql`
    update counterparty_files set deleted_at = now(), deleted_by = ${user.user_id}
    where id = ${id} and tenant_id = ${user.tenant_id} and counterparty_id = ${counterpartyId} and deleted_at is null
      ${onlyOwn ? sql`and uploaded_by = ${user.user_id}` : sql``}
    returning id`;
  if (rows.length === 0) throw new PortalError(onlyOwn ? 'Удалить можно только файл, который загрузили вы' : 'Файл не найден');
}

export async function listCounterpartyFiles(sql: Sql, tenantId: string, counterpartyId: string) {
  return sql`
    select cf.id, cf.category, cf.title, cf.doc_number, cf.doc_date, cf.created_at, cf.file_id, cf.uploaded_by,
           f.name as file_name, f.size_bytes, p.full_name as uploaded_by_name, p.role as uploaded_by_role
    from counterparty_files cf
    join files f on f.id = cf.file_id
    left join profiles p on p.user_id = cf.uploaded_by
    where cf.tenant_id = ${tenantId} and cf.counterparty_id = ${counterpartyId} and cf.deleted_at is null
    order by cf.category = 'contract' desc, cf.doc_date desc nulls last, cf.created_at desc`;
}
