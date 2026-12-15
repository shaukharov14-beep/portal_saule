import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Sql } from '../db';
import { saveUpload, FileError } from '../files';
import { fmtDate, todayKz } from '../money';
import { PortalError } from './orders';
import { STAGE_LABEL } from './crm';
import { ensureChannelPublished } from './manual';
import { loadChannels } from './pricing';
import { CONTRACT_KINDS, isKind, pickChannels, readTerms, termsFromForm, termsShort, termsText, TermsError, type ContractKind, type Terms } from './terms';

type Actor = { user_id: string; tenant_id: string; role: string; counterparty_id?: string | null; client_role?: string | null };

/** Поля, которые подставляются в текст договора. Ключ — как пишется в шаблоне: {{номер}}. */
export const PLACEHOLDERS: { key: string; label: string }[] = [
  { key: 'номер', label: 'номер договора на портале' },
  { key: 'дата', label: 'дата составления' },
  { key: 'город', label: 'город заключения (настройки фабрики)' },
  { key: 'поставщик', label: 'наименование фабрики' },
  { key: 'поставщик_руководитель', label: 'должность и ФИО руководителя фабрики' },
  { key: 'поставщик_основание', label: 'на основании чего действует руководитель фабрики' },
  { key: 'поставщик_реквизиты', label: 'реквизиты фабрики блоком' },
  { key: 'покупатель', label: 'полное наименование клиента из анкеты' },
  { key: 'бин', label: 'БИН/ИИН клиента' },
  { key: 'адрес', label: 'юридический адрес клиента' },
  { key: 'адрес_склада', label: 'фактический адрес / склад клиента' },
  { key: 'банк', label: 'банк, БИК, ИИК, КБе клиента' },
  { key: 'руководитель', label: 'должность и ФИО первого руководителя клиента' },
  { key: 'основание', label: 'на основании чего действует руководитель клиента' },
  { key: 'телефон', label: 'телефон компании клиента' },
  { key: 'email', label: 'email компании клиента' },
  { key: 'условия_оплаты', label: 'условия оплаты (вводит менеджер)' },
  { key: 'условия_доставки', label: 'условия доставки (вводит менеджер)' },
  { key: 'коммерческие_условия', label: 'бонусы сети: ретро, логистический, акционный (вводит менеджер)' },
];

/** Образец: менеджер заменяет его текстом юриста в «Справочники → Договор». */
export const DEFAULT_TEMPLATE = `ДОГОВОР ПОСТАВКИ № {{номер}}

г. {{город}}                                                                                    {{дата}}

{{поставщик}}, именуемое в дальнейшем «Поставщик», в лице {{поставщик_руководитель}}, действующего на основании {{поставщик_основание}}, с одной стороны, и {{покупатель}}, именуемое в дальнейшем «Покупатель», в лице {{руководитель}}, действующего на основании {{основание}}, с другой стороны, заключили настоящий договор о нижеследующем.

1. ПРЕДМЕТ ДОГОВОРА
1.1. Поставщик поставляет, а Покупатель принимает и оплачивает кондитерские изделия (далее — Товар) по заказам, оформленным на портале контрагентов Поставщика.
1.2. Ассортимент, количество и цена Товара указываются в заказе и счёте на оплату. Заказ считается согласованным после подтверждения Поставщиком на портале.

2. ЦЕНА И ПОРЯДОК РАСЧЁТОВ
2.1. Цены на Товар устанавливаются по прайс-листу Поставщика, действующему на дату заказа, с учётом согласованных на портале соглашений.
2.2. {{условия_оплаты}}
2.3. {{коммерческие_условия}}

3. ПОСТАВКА
3.1. {{условия_доставки}}
3.2. Право собственности и риск случайной гибели Товара переходят к Покупателю в момент передачи Товара Покупателю или перевозчику.
3.3. Приёмка по количеству и качеству — при получении. Претензии оформляются актом и направляются через портал в течение 3 рабочих дней.

4. ОТВЕТСТВЕННОСТЬ СТОРОН
4.1. За просрочку оплаты Покупатель уплачивает пеню 0,1% от неоплаченной суммы за каждый день просрочки, но не более 10% от суммы.

5. ЭЛЕКТРОННЫЙ ДОКУМЕНТООБОРОТ
5.1. Стороны признают юридическую силу заказов, соглашений и документов, оформленных на портале контрагентов Поставщика уполномоченными пользователями Сторон.

6. СРОК ДЕЙСТВИЯ
6.1. Договор вступает в силу с даты подписания обеими Сторонами и действует до 31 декабря текущего года. Если ни одна из Сторон не заявила о прекращении за 30 дней до окончания срока, договор продлевается на каждый следующий календарный год.

7. РЕКВИЗИТЫ СТОРОН

Поставщик:
{{поставщик_реквизиты}}

Покупатель:
{{покупатель}}
БИН/ИИН {{бин}}
Адрес: {{адрес}}
{{банк}}
Тел.: {{телефон}}, {{email}}`;

export const CONTRACT_STATUS: Record<string, { label: string; tone: string }> = {
  draft: { label: 'ждёт подписи клиента', tone: 'warn' },
  client_signed: { label: 'ждёт подписи фабрики', tone: 'warn' },
  signed: { label: 'подписан', tone: 'ok' },
  cancelled: { label: 'отменён', tone: 'muted' },
};

const text = (form: FormData, key: string, max: number) => String(form.get(key) ?? '').trim().slice(0, max);

const KIND_TITLE: Record<ContractKind, string> = {
  distributor: 'Дистрибьюторский договор', supply: 'Договор поставки', stm: 'Договор поставки СТМ', external: 'Договор поставки',
};

/** Образец для типа договора; пока своего нет — образец договора поставки (заголовок по типу). */
export async function getTemplate(sql: Sql, tenantId: string, kind: ContractKind = 'supply') {
  const [t] = await sql`
    select * from contract_templates where tenant_id = ${tenantId} and active and kind in (${kind}, 'supply')
    order by (kind = ${kind}) desc, updated_at desc limit 1`;
  if (t && t.kind === kind) return t;
  return { id: t?.id ?? null, kind, title: KIND_TITLE[kind], body: t?.body ?? DEFAULT_TEMPLATE, own: false };
}

export async function saveTemplate(sql: Sql, user: Actor, form: FormData) {
  const kind = String(form.get('kind') ?? 'supply');
  if (!isKind(kind) || kind === 'external') throw new PortalError('Выберите тип договора');
  const title = text(form, 'title', 200) || KIND_TITLE[kind];
  const body = String(form.get('body') ?? '').replace(/\r\n/g, '\n').trim().slice(0, 100_000);
  if (body.length < 50) throw new PortalError('Текст договора слишком короткий');
  const unknown = [...body.matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)].map((m) => m[1]).filter((k) => !PLACEHOLDERS.some((p) => p.key === k));
  if (unknown.length) throw new PortalError(`Неизвестные поля: ${[...new Set(unknown)].map((k) => `{{${k}}}`).join(', ')}`);
  await sql.begin(async (tx) => {
    await tx`update contract_templates set active = false where tenant_id = ${user.tenant_id} and active and kind = ${kind}`;
    await tx`insert into contract_templates (tenant_id, kind, title, body, updated_by) values (${user.tenant_id}, ${kind}, ${title}, ${body}, ${user.user_id})`;
  });
}

export async function getFactory(sql: Sql, tenantId: string) {
  const [f] = await sql`select * from factory_profile where tenant_id = ${tenantId}`;
  return f ?? null;
}

/** Картинка подписи или печати: PNG или JPG до 4 МБ. Пустое поле — оставить прежнюю. */
async function imageUpload(tx: Sql, tenantId: string, form: FormData, key: string): Promise<string | null> {
  const f = form.get(key);
  if (!(f instanceof File) || f.size === 0) return null;
  if (!/\.(png|jpe?g)$/i.test(f.name)) throw new PortalError('Подпись и печать — картинкой PNG (лучше с прозрачным фоном) или JPG');
  try {
    return await saveUpload(tx as never, tenantId, f);
  } catch (e) {
    if (e instanceof FileError) throw new PortalError(e.message);
    throw e;
  }
}

export async function saveFactory(sql: Sql, user: Actor, form: FormData) {
  const row = {
    legal_name: text(form, 'legal_name', 300) || null,
    city_name: text(form, 'city_name', 100) || null,
    requisites: text(form, 'requisites', 3000) || null,
    director_name: text(form, 'director_name', 200) || null,
    director_position: text(form, 'director_position', 200) || null,
    director_basis: text(form, 'director_basis', 200) || null,
  };
  await sql.begin(async (tx) => {
    const sign = await imageUpload(tx as never, user.tenant_id, form, 'sign');
    const stamp = await imageUpload(tx as never, user.tenant_id, form, 'stamp');
    const extra: Record<string, string | null> = {};
    if (sign) extra.sign_file_id = sign;
    if (stamp) extra.stamp_file_id = stamp;
    if (form.get('remove_sign')) extra.sign_file_id = null;
    if (form.get('remove_stamp')) extra.stamp_file_id = null;
    const all = { ...row, ...extra, updated_by: user.user_id };
    await tx`
      insert into factory_profile ${tx({ tenant_id: user.tenant_id, ...all })}
      on conflict (tenant_id) do update set ${tx(all)}, updated_at = now()`;
  });
}

/** Подпись и печать клиента — загружает владелец компании (или менеджер за него по скану). */
export async function saveClientSeal(sql: Sql, user: Actor, counterpartyId: string, form: FormData) {
  if (user.role === 'client' && user.client_role !== 'owner') throw new PortalError('Подпись и печать загружает руководитель компании (роль «владелец»)');
  const [cp] = await sql`select id from counterparties where id = ${counterpartyId} and tenant_id = ${user.tenant_id}`;
  if (!cp) throw new PortalError('Контрагент не найден');
  await sql.begin(async (tx) => {
    const sign = await imageUpload(tx as never, user.tenant_id, form, 'sign');
    const stamp = await imageUpload(tx as never, user.tenant_id, form, 'stamp');
    const set: Record<string, string | null> = {};
    if (sign) set.sign_file_id = sign;
    if (stamp) set.stamp_file_id = stamp;
    if (form.get('remove_sign')) set.sign_file_id = null;
    if (form.get('remove_stamp')) set.stamp_file_id = null;
    if (Object.keys(set).length === 0) throw new PortalError('Выберите файл подписи или печати');
    await tx`
      insert into counterparty_profiles ${tx({ counterparty_id: counterpartyId, tenant_id: user.tenant_id, ...set, updated_by: user.user_id })}
      on conflict (counterparty_id) do update set ${tx({ ...set, updated_by: user.user_id })}, updated_at = now()`;
  });
}

const join = (...xs: (string | null | undefined)[]) => xs.filter(Boolean).join(', ');

/** Значения полей шаблона из анкеты клиента, профиля фабрики и условий. */
export function fieldValues(p: Record<string, any> | undefined, f: Record<string, any> | null, terms: { number: string; date: string; payment: string; delivery: string; bonuses?: string }, tenantName: string) {
  return {
    'номер': terms.number,
    'дата': fmtDate(terms.date),
    'город': f?.city_name ?? 'Тараз',
    'поставщик': f?.legal_name ?? tenantName,
    'поставщик_руководитель': join(f?.director_position, f?.director_name) || '________________',
    'поставщик_основание': f?.director_basis ?? 'Устава',
    'поставщик_реквизиты': f?.requisites ?? '________________',
    'покупатель': p?.legal_name ?? '________________',
    'бин': p?.bin ?? '________________',
    'адрес': p?.legal_address ?? '________________',
    'адрес_склада': p?.actual_address ?? p?.legal_address ?? '________________',
    'банк': join(p?.bank_name, p?.bank_bik && `БИК ${p.bank_bik}`, p?.bank_account && `ИИК ${p.bank_account}`, p?.kbe && `КБе ${p.kbe}`) || '________________',
    'руководитель': join(p?.director_position, p?.director_name) || '________________',
    'основание': p?.director_basis ?? 'Устава',
    'телефон': p?.company_phone ?? '—',
    'email': p?.company_email ?? '—',
    'условия_оплаты': terms.payment,
    'условия_доставки': terms.delivery,
    'коммерческие_условия': terms.bonuses ?? 'Бонусы не предусмотрены.',
  } as Record<string, string>;
}

export const fill = (body: string, v: Record<string, string>) => body.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (m, k) => v[k] ?? m);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Менеджер составляет договор: тип договора и условия работы (оплата, доставка, товарно-кредитный лимит, бонусы сети).
 * Наш образец — текст из шаблона типа с подставленными анкетой и условиями, номер портала «Д-ГГГГ-NNNN».
 * Договор по шаблону контрагента (сети) — на портале только условия; номер и дата — как в договоре, подписанном вне портала.
 */
export async function createDraft(sql: Sql, user: Actor, counterpartyId: string, form: FormData): Promise<string> {
  const kind = String(form.get('kind') ?? '');
  if (!isKind(kind)) throw new PortalError('Выберите тип договора');
  let terms: Terms;
  try { terms = termsFromForm(form); } catch (e) {
    if (e instanceof TermsError) throw new PortalError(e.message);
    throw e;
  }
  const [p] = await sql`select * from counterparty_profiles where counterparty_id = ${counterpartyId} and tenant_id = ${user.tenant_id}`;
  const missing = [['legal_name', 'наименование'], ['bin', 'БИН'], ['legal_address', 'юридический адрес'], ['bank_account', 'ИИК'], ['director_name', 'руководитель']]
    .filter(([k]) => !p?.[k]).map(([, l]) => l);
  if (missing.length) throw new PortalError(`В анкете клиента не заполнено: ${missing.join(', ')}. Попросите клиента заполнить «Профиль → Анкета компании»`);
  const open = await sql`select number from contract_drafts where counterparty_id = ${counterpartyId} and status in ('draft', 'client_signed')`;
  if (open.length) throw new PortalError(`Уже есть неподписанный договор № ${open[0].number} — подпишите или отмените его`);
  const f = await getFactory(sql, user.tenant_id);
  const [tenant] = await sql`select name from tenants where id = ${user.tenant_id}`;
  const txt = termsText(terms);

  let number: string, date: string, title: string, body: string, templateId: string | null = null;
  if (kind === 'external') {
    number = text(form, 'number', 100).replace(/^№\s*/, '');
    date = text(form, 'contract_date', 10);
    if (!number) throw new PortalError('Укажите номер договора — как в договоре, который подписываете с контрагентом');
    if (!DATE_RE.test(date)) throw new PortalError('Укажите дату договора — как в договоре, который подписываете с контрагентом');
    const [dup] = await sql`select 1 from contract_drafts where tenant_id = ${user.tenant_id} and number = ${number}`;
    if (dup) throw new PortalError(`Договор № ${number} уже есть на портале`);
    title = 'Договор поставки (шаблон контрагента)';
    body = [
      `УСЛОВИЯ СОТРУДНИЧЕСТВА ПО ДОГОВОРУ № ${number} от ${fmtDate(date)}`,
      '',
      `Поставщик: ${f?.legal_name ?? tenant?.name ?? 'КФ «Сауле»'}`,
      `Покупатель: ${p?.legal_name ?? ''}, БИН/ИИН ${p?.bin ?? ''}`,
      '',
      `Оплата. ${txt.payment}`,
      `Доставка. ${txt.delivery}`,
      `Коммерческие условия. ${txt.bonuses}`,
      '',
      'Договор заключён по шаблону Покупателя и подписан Сторонами вне портала; юридическую силу имеет он.',
      'На портале Стороны подтверждают условия сотрудничества, по которым оформляются заказы и рассчитываются цены.',
    ].join('\n');
  } else {
    const t = await getTemplate(sql, user.tenant_id, kind);
    const [{ n }] = await sql`select nextval('portal_contract_seq') as n`;
    date = todayKz();
    number = `Д-${date.slice(0, 4)}-${String(n).padStart(4, '0')}`;
    title = t.title;
    templateId = t.id;
    body = fill(t.body, fieldValues(p, f, { number, date, payment: txt.payment, delivery: txt.delivery, bonuses: txt.bonuses }, tenant?.name ?? 'КФ «Сауле»'));
  }
  await sql`
    insert into contract_drafts ${sql({
      tenant_id: user.tenant_id, counterparty_id: counterpartyId, number, template_id: templateId, title, body, kind,
      contract_date: date, terms: sql.json(terms as never) as never,
      payment_terms: txt.payment, delivery_terms: txt.delivery, created_by: user.user_id,
    })}`;
  return number;
}

export async function loadDraft(sql: Sql, tenantId: string, number: string, counterpartyId?: string) {
  const [d] = await sql`
    select d.*, cp.name as counterparty_name,
           cs.full_name as client_signer, cs.email as client_signer_email,
           fs.full_name as factory_signer, fs.email as factory_signer_email,
           ch.code as channel_code, ch.name as channel_name, ps.full_name as price_set_by_name
    from contract_drafts d
    join counterparties cp on cp.id = d.counterparty_id
    left join price_channels ch on ch.id = d.channel_id
    left join profiles ps on ps.user_id = d.price_set_by
    left join profiles cs on cs.user_id = d.client_signed_by
    left join profiles fs on fs.user_id = d.factory_signed_by
    where d.tenant_id = ${tenantId} and d.number = ${number}
      ${counterpartyId ? sql`and d.counterparty_id = ${counterpartyId}` : sql``}`;
  return d ?? null;
}

export async function listDrafts(sql: Sql, tenantId: string, counterpartyId?: string) {
  return sql`
    select d.number, d.title, d.status, d.created_at, d.client_signed_at, d.factory_signed_at, d.original_received_at,
           d.counterparty_id, cp.name as counterparty_name, d.kind, d.terms, d.contract_date, d.channel_id, d.price_set,
           ch.code as channel_code, ch.name as channel_name
    from contract_drafts d join counterparties cp on cp.id = d.counterparty_id
    left join price_channels ch on ch.id = d.channel_id
    where d.tenant_id = ${tenantId} ${counterpartyId ? sql`and d.counterparty_id = ${counterpartyId}` : sql``}
    order by d.created_at desc limit 200`;
}

/**
 * Электронное подписание: пользователь подтверждает, что подписывает текст договора,
 * к договору прикрепляются его подпись и печать на этот момент, если загружены (пока не обязательны); время и подписант фиксируются.
 * Сначала подписывает клиент (руководитель), затем фабрика.
 */
export async function signDraft(sql: Sql, user: Actor, number: string): Promise<SignResult> {
  const factorySigned = await sql.begin(async (tx) => {
    const [d] = await tx`select * from contract_drafts where tenant_id = ${user.tenant_id} and number = ${number} for update`;
    if (!d) throw new PortalError('Договор не найден');
    if (user.role === 'client') {
      if (d.counterparty_id !== user.counterparty_id) throw new PortalError('Договор не найден');
      if (user.client_role !== 'owner') throw new PortalError('Договор подписывает руководитель компании (роль «владелец»)');
      if (d.status !== 'draft') throw new PortalError('Договор уже подписан вами или отменён');
      const [p] = await tx`select sign_file_id, stamp_file_id from counterparty_profiles where counterparty_id = ${d.counterparty_id}`;
      // Пока подпись и печать не обязательны: если картинок нет, договор подписывается без них.
      await tx`
        update contract_drafts set status = 'client_signed', client_signed_by = ${user.user_id}, client_signed_at = now(),
          client_sign_file_id = ${p?.sign_file_id ?? null}, client_stamp_file_id = ${p?.stamp_file_id ?? null}, updated_at = now()
        where id = ${d.id}`;
      return false;
    } else {
      if (d.status !== 'client_signed') throw new PortalError(d.status === 'draft' ? 'Сначала договор подписывает клиент' : 'Договор уже подписан или отменён');
      const [f] = await tx`select sign_file_id, stamp_file_id from factory_profile where tenant_id = ${user.tenant_id}`;
      await tx`
        update contract_drafts set status = 'signed', factory_signed_by = ${user.user_id}, factory_signed_at = now(),
          factory_sign_file_id = ${f?.sign_file_id ?? null}, factory_stamp_file_id = ${f?.stamp_file_id ?? null}, updated_at = now()
        where id = ${d.id}`;
      // Подписанный договор делает кандидата клиентом: он переходит на этап «Подключение» и уходит в 1С через обмен.
      const [cp] = await tx`select client_since, guid_1c from counterparties where id = ${d.counterparty_id} for update`;
      if (cp && !cp.client_since) {
        await tx`update counterparties set client_since = now(), updated_at = now() where id = ${d.counterparty_id}`;
        const [acc] = await tx`select stage from crm_accounts where counterparty_id = ${d.counterparty_id}`;
        await tx`
          insert into crm_accounts (counterparty_id, tenant_id, stage, updated_by)
          values (${d.counterparty_id}, ${user.tenant_id}, 'onboarding', ${user.user_id})
          on conflict (counterparty_id) do update set stage = 'onboarding', updated_at = now(), updated_by = excluded.updated_by`;
        await tx`
          insert into crm_activities (tenant_id, counterparty_id, kind, body, created_by)
          values (${user.tenant_id}, ${d.counterparty_id}, 'stage',
                  ${`${STAGE_LABEL[acc?.stage ?? 'lead'] ?? 'Кандидат'} → Подключение: подписан договор ${d.number}${cp.guid_1c ? '' : ', передаётся в 1С'}`},
                  ${user.user_id})`;
      }
      return true;
    }
  });
  if (!factorySigned) return { state: 'client_signed' };
  return autoAssignChannel(sql, user, number);
}

// ───────── Тип цен по условиям договора и открытие каталога ─────────

export type SignResult = { state: 'client_signed' } | { state: 'active'; channel: string } | { state: 'manual'; reason: string };

/** Подписанный договор: подобрать канал по условиям; один подходящий — назначить и открыть каталог, иначе — ждать менеджера. */
export async function autoAssignChannel(sql: Sql, user: Actor, number: string): Promise<SignResult> {
  const [d] = await sql`select * from contract_drafts where tenant_id = ${user.tenant_id} and number = ${number}`;
  if (!d || d.status !== 'signed') return { state: 'client_signed' };
  if (d.channel_id) { await activateDraft(sql, user, d.id); return { state: 'active', channel: '' }; }
  const terms = readTerms(d.terms);
  if (!terms || !isKind(d.kind)) return { state: 'manual', reason: 'в договоре нет условий работы' };
  const channels = await loadChannels(sql, user.tenant_id);
  const found = pickChannels(channels, d.kind, terms);
  if (found.length !== 1) {
    return { state: 'manual', reason: terms.currency !== 'KZT' ? `договор в ${terms.currency}, цены каналов — в тенге`
      : found.length ? `подходят каналы ${found.map((c) => c.code).join(', ')}` : 'нет канала с такими условиями' };
  }
  await sql`
    update contract_drafts set channel_id = ${found[0].id}, price_set = 'auto', price_set_by = ${user.user_id}, price_set_at = now(), updated_at = now()
    where id = ${d.id}`;
  await activateDraft(sql, user, d.id);
  return { state: 'active', channel: `${found[0].code} ${found[0].name}` };
}

/** Менеджер назначает тип цен (канал) вручную — когда портал не подобрал его сам или нужно поменять. */
export async function setDraftChannel(sql: Sql, user: Actor, number: string, channelId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(channelId)) throw new PortalError('Выберите канал');
  const [d] = await sql`select id, status, channel_id, terms from contract_drafts where tenant_id = ${user.tenant_id} and number = ${number}`;
  if (!d) throw new PortalError('Договор не найден');
  if (d.status !== 'signed') throw new PortalError('Тип цен назначается подписанному договору');
  const t = readTerms(d.terms);
  if (!t) throw new PortalError('В договоре нет условий работы — заведите условия в блоке «Договоры с условиями»');
  if (t.currency !== 'KZT') throw new PortalError(`Договор в ${t.currency}, а цены каналов — в тенге. Заведите условия с типом цен в ${t.currency} в блоке «Договоры с условиями»`);
  const channels = await loadChannels(sql, user.tenant_id);
  const ch = channels.find((c) => c.id === channelId);
  if (!ch) throw new PortalError('Канал не найден или отключён');
  await sql`
    update contract_drafts set channel_id = ${ch.id}, price_set = 'manual', price_set_by = ${user.user_id}, price_set_at = now(), updated_at = now()
    where id = ${d.id}`;
  await activateDraft(sql, user, d.id);
  return `${ch.code} ${ch.name}`;
}

export const draftContractGuid = (draftId: string) => `portal:draft:${draftId}`;

/**
 * Каталог клиента: цены канала публикуются (если ещё не опубликованы), заводится договор с условиями
 * (тип цен портала, отсрочка, товарно-кредитный лимит). Повторный вызов обновляет условия.
 */
async function activateDraft(sql: Sql, user: Actor, draftId: string) {
  const [d] = await sql`select * from contract_drafts where id = ${draftId} and tenant_id = ${user.tenant_id}`;
  const terms = readTerms(d?.terms);
  if (!d || !d.channel_id || !terms) return;
  const channels = await loadChannels(sql, user.tenant_id, false);
  const ch = channels.find((c) => c.id === d.channel_id);
  if (!ch) throw new PortalError('Канал не найден');
  const priceTypeId = await ensureChannelPublished(sql, user as never, ch);
  const delay = terms.payment === 'prepay' ? 0 : terms.days;
  await sql`
    insert into contracts (tenant_id, guid_1c, counterparty_id, number, contract_date, currency, price_type_id,
                           payment_delay_days, credit_limit, active, updated_by)
    values (${user.tenant_id}, ${draftContractGuid(d.id)}, ${d.counterparty_id}, ${d.number}, ${d.contract_date}, 'KZT',
            ${priceTypeId}, ${delay}, ${terms.credit_limit}, true, ${user.user_id})
    on conflict (tenant_id, guid_1c) do update set price_type_id = excluded.price_type_id, payment_delay_days = excluded.payment_delay_days,
      credit_limit = excluded.credit_limit, active = true, updated_by = excluded.updated_by, updated_at = now()`;
  await sql`
    insert into crm_activities (tenant_id, counterparty_id, kind, body, created_by)
    values (${user.tenant_id}, ${d.counterparty_id}, 'note',
            ${`Договор ${d.number}: тип цен ${ch.code} ${ch.name} (${d.price_set === 'manual' ? 'назначен вручную' : 'по условиям договора'}), ${termsShort(terms)}. Каталог открыт`},
            ${user.user_id})`;
}

export async function cancelDraft(sql: Sql, user: Actor, number: string, reason: string) {
  if (!reason.trim()) throw new PortalError('Укажите причину отмены');
  const r = await sql`
    update contract_drafts set status = 'cancelled', cancel_reason = ${reason.trim().slice(0, 500)}, updated_at = now()
    where tenant_id = ${user.tenant_id} and number = ${number} and status in ('draft', 'client_signed') returning id`;
  if (!r.length) throw new PortalError('Подписанный договор не отменяется на портале — оформите расторжение');
}

export async function markOriginal(sql: Sql, user: Actor, number: string) {
  const r = await sql`
    update contract_drafts set original_received_at = now(), updated_at = now()
    where tenant_id = ${user.tenant_id} and number = ${number} and status = 'signed' and original_received_at is null returning id`;
  if (!r.length) throw new PortalError('Отметить оригинал можно только у подписанного договора');
}

/** Картинка из files как data: URI — чтобы подпись и печать печатались вместе со страницей без отдельного доступа к файлу. */
export async function imageDataUri(sql: Sql, tenantId: string, id: string | null | undefined): Promise<string | null> {
  if (!id) return null;
  const [f] = await sql`select mime, storage_path, data from files where id = ${id} and tenant_id = ${tenantId}`;
  if (!f || !String(f.mime).startsWith('image/')) return null;
  let bytes: Buffer;
  if (f.data) bytes = Buffer.from(f.data);
  else {
    const root = process.env.FILES_DIR;
    if (!root) return null;
    const abs = path.resolve(root, f.storage_path);
    if (!abs.startsWith(path.resolve(root) + path.sep)) return null;
    bytes = await readFile(abs);
  }
  return `data:${f.mime};base64,${bytes.toString('base64')}`;
}
