import type { Sql } from '@/lib/db';
import { num } from '@/lib/fmt';
import { AGREEMENT_ACTION } from '@/lib/labels';
import { KINDS } from '@/lib/portal/marketing';
import { FACTORY_DOC_FIELDS } from '@/lib/portal/shipdocs';

/**
 * Журнал изменений фундаментальных документов: договоры (условия из 1С и портала, договоры портала),
 * маркетинговые соглашения, цены, себестоимость, реквизиты фабрики и шаблон договора, правила плана, этапы клиентов.
 * Источники — истории, которые уже ведутся (agreement_messages, contract_drafts, pricing_log, product_costs,
 * crm_activities), и change_log (миграция 0014) для того, у чего истории не было.
 */
export const CHANGE_KINDS: Record<string, string> = {
  contract: 'Договоры',
  agreement: 'Маркетинговые соглашения',
  price: 'Цены',
  cost: 'Себестоимость',
  factory: 'Реквизиты фабрики и шаблон договора',
  settings: 'Правила плана',
  stage: 'Этапы клиентов',
};

export type Change = {
  at: string;
  kind: keyof typeof CHANGE_KINDS;
  title: string;
  href: string | null;
  lines: string[];
  cpId: string | null;
  cpName: string | null;
  owner: string | null;            // ответственный за клиента
  who: string | null;              // кто изменил: ФИО, «1С» или пусто
  whoSide: 'factory' | 'client' | '1c' | null;
  whoContact: string | null;       // телефон и email — чтобы задать вопрос
};

export type ChangeFilter = { from: string; to: string; kind?: string; cp?: string };

const FIELD: Record<string, string> = {
  number: 'Номер', contract_date: 'Дата договора', currency: 'Валюта', price_type: 'Тип цен',
  payment_delay_days: 'Отсрочка, дней', credit_limit: 'Кредитный лимит', active: 'Действует',
  incoterms: 'Инкотермс', delivery_point: 'Пункт поставки',
  legal_name: 'Наименование', city_name: 'Город договора', requisites: 'Реквизиты',
  director_name: 'Руководитель', director_position: 'Должность руководителя', director_basis: 'Действует на основании',
  sign: 'Подпись', stamp: 'Печать', body: 'Текст шаблона',
  plan_growth_pct: 'Прирост плана к прошлому году, %', amounts_include_vat: 'Суммы реализаций 1С с НДС',
};
for (const f of FACTORY_DOC_FIELDS) FIELD[`docs.${f.key}`] = `Документы: ${f.label.toLowerCase()}`;

const short = (s: string) => (s.length > 120 ? `${s.slice(0, 117).trimEnd()}…` : s).replace(/\s*\n\s*/g, ' / ');

function fmtValue(f: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return f === 'credit_limit' ? 'не установлен' : '—';
  const s = String(v);
  if (s === 'true') return 'да';
  if (s === 'false') return 'нет';
  if (f === 'credit_limit' || f === 'payment_delay_days' || f === 'plan_growth_pct') return num(Number(s), Number(s) % 1 ? 2 : 0);
  if (f === 'contract_date' && /^\d{4}-\d{2}-\d{2}/.test(s)) return `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)}`;
  return short(s);
}

function diffLines(changes: { f: string; o: unknown; n: unknown }[], isNew: boolean): string[] {
  // Новый договор — одной строкой: номер уже в заголовке, «действует: да» очевидно.
  if (isNew) {
    const parts = changes.filter((c) => c.f !== 'number' && !(c.f === 'active' && String(c.n) === 'true'))
      .map((c) => `${(FIELD[c.f] ?? c.f).toLowerCase()} ${fmtValue(c.f, c.n)}`);
    return parts.length ? [parts.join(' · ')] : [];
  }
  return changes.map((c) => {
    const label = FIELD[c.f] ?? c.f;
    return isNew || c.o === null || c.o === undefined
      ? `${label}: ${fmtValue(c.f, c.n)}`
      : `${label}: ${fmtValue(c.f, c.o)} → ${fmtValue(c.f, c.n)}`;
  });
}

const dmy = (d: string | null) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : '');

export async function loadChanges(sql: Sql, tenantId: string, f: ChangeFilter, limit = 500): Promise<{ rows: Change[]; truncated: boolean }> {
  // Границы периода — по Алматы, включительно.
  const t1 = `${f.from}T00:00:00+05:00`;
  const t2 = `${f.to}T23:59:59.999+05:00`;
  const want = (k: string) => !f.kind || f.kind === k;
  const cp = f.cp || null;
  const parts: Promise<Change[]>[] = [];

  // Профили — для имени, стороны и контактов.
  const person = (r: Record<string, unknown>, prefix = 'u') => ({
    who: (r[`${prefix}_name`] as string) ?? null,
    whoSide: r[`${prefix}_role`] ? (r[`${prefix}_role`] === 'client' ? 'client' as const : 'factory' as const) : null,
    whoContact: [r[`${prefix}_phone`], r[`${prefix}_email`]].filter(Boolean).join(', ') || null,
  });

  if (want('contract') || want('factory') || want('settings')) {
    parts.push(sql`
      select l.at, l.kind, l.title, l.changes, l.source, l.object_id, l.counterparty_id as cp_id, cp.name as cp_name,
             u.full_name as u_name, u.role as u_role, u.phone as u_phone, u.email as u_email, o.full_name as owner
      from change_log l
      left join counterparties cp on cp.id = l.counterparty_id
      left join profiles u on u.user_id = l.actor
      left join crm_accounts ca on ca.counterparty_id = l.counterparty_id
      left join profiles o on o.user_id = ca.owner_user_id
      where l.tenant_id = ${tenantId} and l.at between ${t1} and ${t2}
        and (${f.kind ?? null}::text is null or l.kind = ${f.kind ?? ''} or (${f.kind ?? ''} = 'factory' and l.kind = 'template'))
        and (${cp}::uuid is null or l.counterparty_id = ${cp})
      order by l.at desc limit ${limit}`.then((rs) => rs.map((r) => {
      const kind = r.kind === 'template' ? 'factory' : r.kind;
      const is1c = r.source === '1c';
      return {
        at: r.at, kind, title: r.title,
        href: r.kind === 'contract' && r.cp_id ? `/manager/sales/client/${r.cp_id}/documents`
          : r.kind === 'settings' ? '/manager/reports/data' : '/manager/contracts/settings',
        lines: diffLines(r.changes ?? [], String(r.title).startsWith('Новый')),
        cpId: r.cp_id, cpName: r.cp_name, owner: r.owner,
        ...(is1c ? { who: '1С', whoSide: '1c' as const, whoContact: null } : person(r)),
      };
    })));
  }

  if (want('contract')) {
    // Договоры портала: составлен, подписан клиентом, подписан фабрикой, отменён, оригинал получен.
    parts.push(sql`
      select d.number, d.title, d.counterparty_id as cp_id, cp.name as cp_name, o.full_name as owner,
             e.at, e.ev, d.payment_terms, d.delivery_terms, d.cancel_reason,
             u.full_name as u_name, u.role as u_role, u.phone as u_phone, u.email as u_email
      from contract_drafts d
      join counterparties cp on cp.id = d.counterparty_id
      left join crm_accounts ca on ca.counterparty_id = d.counterparty_id
      left join profiles o on o.user_id = ca.owner_user_id
      cross join lateral (values
        ('created', d.created_at, d.created_by),
        ('client_signed', d.client_signed_at, d.client_signed_by),
        ('signed', d.factory_signed_at, d.factory_signed_by),
        ('cancelled', case when d.status = 'cancelled' then d.updated_at end, null::uuid),
        ('original', d.original_received_at, null::uuid)
      ) as e(ev, at, by)
      left join profiles u on u.user_id = e.by
      where d.tenant_id = ${tenantId} and e.at between ${t1} and ${t2}
        and (${cp}::uuid is null or d.counterparty_id = ${cp})`.then((rs) => rs.map((r) => {
      const ev: Record<string, string> = {
        created: 'составлен', client_signed: 'подписан клиентом', signed: 'подписан фабрикой — действует',
        cancelled: 'отменён', original: 'получен оригинал',
      };
      return {
        at: r.at, kind: 'contract', title: `Договор портала ${r.number}: ${ev[r.ev]}`,
        href: `/contract/${encodeURIComponent(r.number)}`,
        lines: r.ev === 'created' ? [`Оплата: ${short(r.payment_terms)}`, `Доставка: ${short(r.delivery_terms)}`]
          : r.ev === 'cancelled' && r.cancel_reason ? [`Причина: ${short(r.cancel_reason)}`] : [],
        cpId: r.cp_id, cpName: r.cp_name, owner: r.owner, ...person(r),
      };
    })));
  }

  if (want('agreement')) {
    parts.push(sql`
      select m.created_at as at, m.action, m.proposed_pct, m.proposed_from::text as pf, m.proposed_to::text as pt, m.body,
             a.number, a.kind, a.title, a.counterparty_id as cp_id, cp.name as cp_name, o.full_name as owner,
             u.full_name as u_name, u.role as u_role, u.phone as u_phone, u.email as u_email
      from agreement_messages m
      join agreements a on a.id = m.agreement_id
      join counterparties cp on cp.id = a.counterparty_id
      left join crm_accounts ca on ca.counterparty_id = a.counterparty_id
      left join profiles o on o.user_id = ca.owner_user_id
      left join profiles u on u.user_id = m.author_user_id
      where a.tenant_id = ${tenantId} and m.action <> 'comment' and m.created_at between ${t1} and ${t2}
        and (${cp}::uuid is null or a.counterparty_id = ${cp})
      union all
      select r.decided_at, 'report_' || r.status, null, null, null, coalesce(r.decision, '') || ' (отчёт на ' || r.amount_kzt::text || ' ₸)',
             a.number, a.kind, a.title, a.counterparty_id, cp.name, o.full_name,
             u.full_name, u.role, u.phone, u.email
      from agreement_reports r
      join agreements a on a.id = r.agreement_id
      join counterparties cp on cp.id = a.counterparty_id
      left join crm_accounts ca on ca.counterparty_id = a.counterparty_id
      left join profiles o on o.user_id = ca.owner_user_id
      left join profiles u on u.user_id = r.decided_by
      where r.tenant_id = ${tenantId} and r.status in ('accepted', 'rejected') and r.decided_at between ${t1} and ${t2}
        and (${cp}::uuid is null or a.counterparty_id = ${cp})`.then((rs) => rs.map((r) => {
      const act = r.action === 'report_accepted' ? 'отчёт принят' : r.action === 'report_rejected' ? 'отчёт отклонён'
        : (AGREEMENT_ACTION[r.action] ?? r.action).toLowerCase();
      const lines: string[] = [];
      if (r.proposed_pct !== null) lines.push(`Скидка: ${num(Number(r.proposed_pct), Number(r.proposed_pct) % 1 ? 2 : 0)}%`);
      if (r.pf && r.pt) lines.push(`Период: ${dmy(r.pf)} – ${dmy(r.pt)}`);
      if (r.body && String(r.body).trim()) lines.push(short(String(r.body).trim()));
      return {
        at: r.at, kind: 'agreement',
        title: `Соглашение ${r.number} (${KINDS[r.kind]?.short ?? r.kind}${r.title ? `: ${r.title}` : ''}): ${act}`,
        href: `/manager/agreements/${encodeURIComponent(r.number)}`,
        lines, cpId: r.cp_id, cpName: r.cp_name, owner: r.owner, ...person(r),
      };
    })));
  }

  if (want('price') && !cp) {
    parts.push(sql`
      select l.created_at as at, l.summary, l.valid_from::text as vf, l.kind,
             u.full_name as u_name, u.role as u_role, u.phone as u_phone, u.email as u_email
      from pricing_log l left join profiles u on u.user_id = l.actor
      where l.tenant_id = ${tenantId} and l.created_at between ${t1} and ${t2}
      order by l.created_at desc limit ${limit}`.then((rs) => rs.map((r) => ({
      at: r.at, kind: 'price', title: short(r.summary),
      href: r.kind === 'channel' ? '/manager/products/channels' : '/manager/products',
      lines: r.vf ? [`Действует с ${dmy(r.vf)}`] : [],
      cpId: null, cpName: null, owner: null, ...person(r),
    }))));
  }

  if (want('cost') && !cp) {
    // Себестоимость загружается файлом — одна запись на загрузку.
    parts.push(sql`
      select max(c.uploaded_at) as at, c.valid_from::text as vf, count(*)::int as n,
             u.full_name as u_name, u.role as u_role, u.phone as u_phone, u.email as u_email
      from product_costs c left join profiles u on u.user_id = c.uploaded_by
      where c.tenant_id = ${tenantId} and c.uploaded_at between ${t1} and ${t2}
      group by date_trunc('minute', c.uploaded_at), c.valid_from, c.uploaded_by, u.full_name, u.role, u.phone, u.email`.then((rs) => rs.map((r) => ({
      at: r.at, kind: 'cost', title: `Себестоимость: ${r.n} ${r.n % 10 === 1 && r.n % 100 !== 11 ? 'позиция' : 'позиций'}`,
      href: '/manager/costs', lines: [`Действует с ${dmy(r.vf)}`],
      cpId: null, cpName: null, owner: null, ...person(r),
    }))));
  }

  if (want('stage')) {
    parts.push(sql`
      select a.created_at as at, a.body, a.counterparty_id as cp_id, cp.name as cp_name, o.full_name as owner,
             u.full_name as u_name, u.role as u_role, u.phone as u_phone, u.email as u_email
      from crm_activities a
      join counterparties cp on cp.id = a.counterparty_id
      left join crm_accounts ca on ca.counterparty_id = a.counterparty_id
      left join profiles o on o.user_id = ca.owner_user_id
      left join profiles u on u.user_id = a.created_by
      where a.tenant_id = ${tenantId} and a.kind = 'stage' and a.created_at between ${t1} and ${t2}
        and (${cp}::uuid is null or a.counterparty_id = ${cp})
      order by a.created_at desc limit ${limit}`.then((rs) => rs.map((r) => ({
      at: r.at, kind: 'stage', title: `Этап: ${short(r.body)}`,
      href: `/manager/sales/client/${r.cp_id}`, lines: [],
      cpId: r.cp_id, cpName: r.cp_name, owner: r.owner, ...person(r),
    }))));
  }

  const all = (await Promise.all(parts)).flat()
    .map((c) => ({ ...c, at: new Date(c.at).toISOString() }) as Change)
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return { rows: all.slice(0, limit), truncated: all.length > limit };
}
