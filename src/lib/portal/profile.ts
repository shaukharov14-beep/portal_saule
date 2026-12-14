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
      { key: 'region', label: 'Регион', hint: 'Жамбылская обл. / Узбекистан, Ташкент — для отчётов фабрики по регионам' },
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

// ───────── Анкета бизнеса клиента (для оценки дистрибьютора и планирования маркетинга) ─────────

export type BizField = {
  key: string; label: string; hint?: string; wide?: boolean;
  type: 'int' | 'text' | 'area' | 'choice';
  options?: [string, string][];
};

export const BUSINESS_SECTIONS: { title: string; note?: string; fields: BizField[] }[] = [
  {
    title: 'Штат',
    fields: [
      { key: 'staff_total', label: 'Сотрудников всего', type: 'int' },
      { key: 'staff_details', label: 'Должности и количество', type: 'area', wide: true, hint: 'Торговые представители — 8\nСупервайзеры — 2\nВодители-экспедиторы — 5' },
    ],
  },
  {
    title: 'Доставка',
    fields: [
      { key: 'vehicles_own', label: 'Машин своих', type: 'int' },
      { key: 'vehicles_rented', label: 'Машин арендованных', type: 'int' },
      { key: 'vehicle_branding', label: 'Можно нанести рекламу на будки', type: 'choice', options: [['', '—'], ['yes', 'Да'], ['no', 'Нет'], ['partly', 'На часть машин']] },
    ],
  },
  {
    title: 'Активная клиентская база',
    note: 'Количество торговых точек, которые покупают у вас регулярно.',
    fields: [
      { key: 'outlets_modern', label: 'Современная розница (сети)', type: 'int' },
      { key: 'outlets_traditional', label: 'Традиционная розница (магазины у дома)', type: 'int' },
      { key: 'outlets_wholesale', label: 'Оптовый канал (рынки, базары)', type: 'int' },
      { key: 'coverage', label: 'Покрытие близлежащих районов', type: 'area', wide: true, hint: 'Какие районы и города обслуживаете' },
      { key: 'branches', label: 'Филиалы или оперативные склады', type: 'area', wide: true },
      { key: 'other_supply', label: 'Другой формат обеспечения продукцией', type: 'text', wide: true, hint: 'субдистрибьюторы, ван-селлинг…' },
    ],
  },
  {
    title: 'Товары в портфеле',
    fields: [
      { key: 'portfolio', label: 'Бренды и товарные категории', type: 'area', wide: true, hint: 'Бренд — категория, по строке' },
    ],
  },
  {
    title: 'Склад',
    fields: [
      { key: 'warehouse_ownership', label: 'Склад', type: 'choice', options: [['', '—'], ['own', 'Собственный'], ['rented', 'Арендованный'], ['mixed', 'Свой и арендованный']] },
      { key: 'warehouse_dry_m2', label: 'Площадь сухого склада, м²', type: 'int' },
      { key: 'warehouse_cold_m2', label: 'Площадь холодного склада, м²', type: 'int', hint: 'если есть' },
    ],
  },
];

export const BUSINESS_FIELDS = BUSINESS_SECTIONS.flatMap((s) => s.fields);

export async function saveBusinessProfile(sql: Sql, user: Actor, counterpartyId: string, form: FormData) {
  const out: Record<string, string | number> = {};
  for (const f of BUSINESS_FIELDS) {
    const raw = String(form.get(f.key) ?? '').trim();
    if (!raw) continue;
    if (f.type === 'int') {
      const n = raw.replace(/\s/g, '');
      if (!/^\d{1,7}$/.test(n)) throw new PortalError(`«${f.label}» — целое число`);
      out[f.key] = Number(n);
    } else if (f.type === 'choice') {
      if (!f.options!.some(([v]) => v === raw)) throw new PortalError(`«${f.label}»: выберите из списка`);
      out[f.key] = raw;
    } else {
      out[f.key] = raw.slice(0, f.type === 'area' ? 2000 : 300);
    }
  }
  await sql`
    insert into counterparty_profiles (counterparty_id, tenant_id, business, updated_by)
    values (${counterpartyId}, ${user.tenant_id}, ${sql.json(out)}, ${user.user_id})
    on conflict (counterparty_id) do update set business = excluded.business, updated_by = excluded.updated_by, updated_at = now()`;
}

/** Значение поля анкеты бизнеса для показа. */
export function businessValue(f: BizField, v: unknown): string {
  if (v === undefined || v === null || v === '') return '';
  if (f.type === 'choice') return f.options!.find(([k]) => k === v)?.[1] ?? String(v);
  if (f.type === 'int') return Number(v).toLocaleString('ru-RU');
  return String(v);
}
