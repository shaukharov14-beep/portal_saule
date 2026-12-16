// CRM блока «Продажи»: этапы, показатели территории (АКБ, ОКБ, средняя продажа в точку), сигналы «что сделать».
import type { Sql } from '../db';
import { toCents, todayKz } from '../money';
import { PortalError } from './orders';

// Воронка: кандидат (до подписания договора на портале) → клиент. «Отказ» — архив кандидатов, на доске не показывается.
export const CANDIDATE_STAGES = ['lead', 'talks', 'monitoring'] as const;
export const CLIENT_STAGES = ['onboarding', 'active', 'growth', 'risk', 'pause', 'inactive'] as const;
export const STAGES = [...CANDIDATE_STAGES, ...CLIENT_STAGES] as const;
export const ALL_STAGES = [...STAGES, 'declined'] as const;
export type Stage = (typeof ALL_STAGES)[number];
/** Не ждём закупок: «Пауза» и «Не работаем» — сигналы про заказы и АКБ не нужны. */
export const isIdleStage = (s: string) => s === 'pause' || s === 'inactive';
/** «Не работаем» — группа «Неактивные» в списке воронки. */
export const isInactiveStage = (s: string) => s === 'inactive';
export const isCandidateStage = (s: string) => (CANDIDATE_STAGES as readonly string[]).includes(s) || s === 'declined';

export const STAGE_LABEL: Record<string, string> = {
  lead: 'Новый кандидат',
  talks: 'Переговоры',
  monitoring: 'Мониторинг',
  declined: 'Отказ',
  onboarding: 'Подключение',
  active: 'Работаем',
  growth: 'Развитие',
  risk: 'Риск',
  pause: 'Пауза',
  inactive: 'Не работаем',
};
export const STAGE_HINT: Record<string, string> = {
  lead: 'анкета и оценка',
  talks: 'условия, договор',
  monitoring: 'проверяем на территории',
  declined: 'не работаем',
  onboarding: 'договор подписан, первые заказы, заведение в 1С',
  active: 'стабильные закупки',
  growth: 'расширяем АКБ и ассортимент',
  risk: 'падение, долг, нет заказов',
  pause: 'временно не работаем',
  inactive: 'клиент не работает с фабрикой',
};
export const STAGE_TONE: Record<string, string> = {
  lead: '', talks: 'info', monitoring: 'warn', declined: 'bad',
  onboarding: 'info', active: 'ok', growth: 'accent', risk: 'bad', pause: '', inactive: 'bad',
};

export const ACTIVITY_LABEL: Record<string, string> = {
  call: 'Звонок',
  meeting: 'Встреча',
  visit: 'Выезд на территорию',
  message: 'Переписка',
  note: 'Заметка',
  task_done: 'Выполнено',
  stage: 'Этап',
};
export const ACTIVITY_KINDS = ['call', 'meeting', 'visit', 'message', 'note'] as const;

// ── Месяцы ──

/** "2026-11" → "2026-11-01"; неверное значение → null. */
export function parseMonth(v: string | undefined | null): string | null {
  if (!v || !/^\d{4}-(0[1-9]|1[0-2])$/.test(v)) return null;
  return `${v}-01`;
}
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 10);
}
export function currentMonth(): string {
  return todayKz().slice(0, 7) + '-01';
}
const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
export function monthLabel(month: string, short = false): string {
  const [y, m] = month.split('-').map(Number);
  return short ? `${MONTHS_SHORT[m - 1]} ${String(y).slice(2)}` : `${MONTHS[m - 1]} ${y}`;
}
export const monthKey = (d: Date | string) => (typeof d === 'string' ? d : d.toISOString()).slice(0, 7);

/** Месяц по умолчанию: последний месяц с показателями (не позже текущего), иначе прошлый. */
export async function defaultMonth(sql: Sql, tenantId: string): Promise<string> {
  const cur = currentMonth();
  const [r] = await sql`select max(month) as m from territory_stats where tenant_id = ${tenantId} and month <= ${cur}`;
  return r?.m ? monthKey(r.m) + '-01' : addMonths(cur, -1);
}

// ── Показатели ──

/** Средняя продажа в точку в сотых: sell-out / АКБ, округление до сотых. */
export function avgPerPoint(amount: string | null | undefined, akb: number | null | undefined): bigint | null {
  if (amount === null || amount === undefined || !akb) return null;
  const c = toCents(amount);
  const d = BigInt(akb);
  const q = c / d;
  return (c % d) * 2n >= d ? q + 1n : q;
}

/** Изменение в процентах (для показа, не для денег). */
export function deltaPct(now: number | bigint | null, prev: number | bigint | null): number | null {
  if (now === null || prev === null || Number(prev) === 0) return null;
  return Math.round(((Number(now) - Number(prev)) / Number(prev)) * 1000) / 10;
}

/**
 * Показатели территории по месяцам: введённые менеджером, а где есть обработанный sell-out за календарный месяц —
 * АКБ и сумма считаются из него (уникальные точки и сумма продаж). ОКБ знает только менеджер.
 */
function statsSource(sql: Sql, tenantId: string) {
  return sql`(
    select coalesce(m.counterparty_id, so.counterparty_id) as counterparty_id,
           coalesce(m.month, so.month) as month,
           m.okb, coalesce(so.akb, m.akb) as akb, coalesce(so.sellout_amount, m.sellout_amount) as sellout_amount,
           m.currency, m.comment, m.updated_at,
           case when so.akb is not null then 'sellout' else 'manual' end as source
    from (select * from territory_stats where tenant_id = ${tenantId}) m
    full join (
      select u.counterparty_id, date_trunc('month', u.period_from)::date as month,
             count(distinct nullif(trim(l.outlet), ''))::int as akb, sum(l.amount) as sellout_amount
      from sellout_uploads u join sellout_lines l on l.upload_id = u.id
      where u.tenant_id = ${tenantId} and u.status = 'done'
        and date_trunc('month', u.period_from) = date_trunc('month', u.period_to)
      group by 1, 2
    ) so on so.counterparty_id = m.counterparty_id and so.month = m.month
  )`;
}

export type Signal = { tone: 'bad' | 'warn' | 'info'; text: string };

export type SalesRow = {
  id: string; name: string; country: string | null;
  is_client: boolean; in_1c: boolean; onec_error: string | null;
  stage: Stage; territory: string | null; owner_name: string | null;
  next_action: string | null; next_action_date: string | null;
  currency: string;
  okb: number | null; akb: number | null; sellout: string | null; source: string | null;
  akb_prev: number | null; sellout_prev: string | null;
  avg: bigint | null; avg_prev: bigint | null;
  coverage: number | null;
  shipped: string; orders_month: number;
  last_order: string | null; days_since_order: number | null;
  waiting: number; errors: number;
  debt: string | null; overdue: string | null;
  last_touch: string | null;
  signals: Signal[];
};

const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
const iso = (d: unknown) => (d ? (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10) : null);

/** Вся воронка: кандидаты и клиенты (с договором 1С или только подписанным на портале). CRM-карточка, показатели месяца и прошлого месяца, первичные продажи, сигналы. */
export async function salesRows(sql: Sql, tenantId: string, month: string, counterpartyId?: string): Promise<SalesRow[]> {
  const prev = addMonths(month, -1);
  const next = addMonths(month, 1);
  const rows = await sql`
    with ts as ${statsSource(sql, tenantId)}
    select cp.id, cp.name, cp.country,
           cp.client_since is not null as is_client, cp.guid_1c is not null as in_1c, cp.onec_error,
           coalesce(a.stage, case when cp.client_since is null then 'lead' else 'active' end) as stage,
           a.territory, a.next_action, a.next_action_date, ow.full_name as owner_name,
           coalesce(main.currency, 'KZT') as currency,
           s.okb, s.akb, s.sellout_amount as sellout, s.source,
           sp.akb as akb_prev, sp.sellout_amount as sellout_prev,
           coalesce(sh.amount, 0) as shipped,
           coalesce(om.n, 0)::int as orders_month,
           ol.last_order, coalesce(ow2.waiting, 0)::int as waiting, coalesce(ow2.errors, 0)::int as errors,
           bal.debt, bal.overdue,
           act.last_touch
    from counterparties cp
    left join lateral (
      select currency from contracts c where c.counterparty_id = cp.id
      order by c.active desc, c.contract_date desc nulls last limit 1
    ) main on true
    left join crm_accounts a on a.counterparty_id = cp.id
    left join profiles ow on ow.user_id = a.owner_user_id
    left join ts s on s.counterparty_id = cp.id and s.month = ${month}
    left join ts sp on sp.counterparty_id = cp.id and sp.month = ${prev}
    left join lateral (
      select sum(d.amount) as amount from documents d
      where d.counterparty_id = cp.id and d.kind = 'shipment' and not d.deleted
        and d.doc_date >= ${month} and d.doc_date < ${next} and d.currency = coalesce(main.currency, 'KZT')
    ) sh on true
    left join lateral (
      select count(*) as n from orders o where o.counterparty_id = cp.id
        and o.order_date >= ${month} and o.order_date < ${next} and o.status not in ('draft', 'rejected', 'cancelled')
    ) om on true
    left join lateral (
      select max(order_date) as last_order from orders o
      where o.counterparty_id = cp.id and o.status not in ('draft', 'rejected', 'cancelled')
    ) ol on true
    left join lateral (
      select count(*) filter (where status in ('submitted', 'needs_approval')) as waiting,
             count(*) filter (where status = 'confirmed' and exchange_error_code is not null) as errors
      from orders o where o.counterparty_id = cp.id
    ) ow2 on true
    left join lateral (
      select sum(b.debt) as debt, sum(b.overdue) as overdue from balances b
      join contracts c on c.id = b.contract_id
      where c.counterparty_id = cp.id and b.currency = coalesce(main.currency, 'KZT')
    ) bal on true
    left join lateral (
      select max(created_at) as last_touch from crm_activities x where x.counterparty_id = cp.id and x.kind <> 'stage'
    ) act on true
    where cp.tenant_id = ${tenantId} and not cp.deleted
      ${counterpartyId ? sql`and cp.id = ${counterpartyId}` : sql``}
    order by cp.name`;

  const today = todayKz();
  return rows.map((r) => {
    const akb = r.akb === null ? null : Number(r.akb);
    const akbPrev = r.akb_prev === null ? null : Number(r.akb_prev);
    const okb = r.okb === null ? null : Number(r.okb);
    const lastOrder = iso(r.last_order);
    const nextDate = iso(r.next_action_date);
    const row: SalesRow = {
      id: r.id, name: r.name, country: r.country,
      is_client: r.is_client, in_1c: r.in_1c, onec_error: r.onec_error,
      stage: r.stage, territory: r.territory, owner_name: r.owner_name,
      next_action: r.next_action, next_action_date: nextDate,
      currency: r.currency,
      okb, akb, sellout: r.sellout, source: r.source,
      akb_prev: akbPrev, sellout_prev: r.sellout_prev,
      avg: avgPerPoint(r.sellout, akb), avg_prev: avgPerPoint(r.sellout_prev, akbPrev),
      coverage: okb && akb !== null ? Math.round((akb / okb) * 1000) / 10 : null,
      shipped: String(r.shipped), orders_month: r.orders_month,
      last_order: lastOrder, days_since_order: lastOrder ? days(lastOrder, today) : null,
      waiting: r.waiting, errors: r.errors,
      debt: r.debt, overdue: r.overdue,
      last_touch: r.last_touch ? new Date(r.last_touch).toISOString() : null,
      signals: [],
    };
    row.signals = signalsFor(row, today);
    return row;
  });
}

/** Что требует действия менеджера — по убыванию важности. */
function signalsFor(r: SalesRow, today: string): Signal[] {
  const s: Signal[] = [];
  if (!r.is_client) {
    // Кандидат: только следующий шаг — заказов, долгов и АКБ у него ещё нет.
    if (r.stage === 'declined') return s;
    if (r.next_action_date && r.next_action_date < today) s.push({ tone: 'bad', text: 'Действие просрочено' });
    if (r.next_action_date === today) s.push({ tone: 'warn', text: 'Действие на сегодня' });
    if (!r.next_action) s.push({ tone: 'info', text: 'Нет следующего шага' });
    return s;
  }
  if (r.onec_error) s.push({ tone: 'bad', text: '1С не создала контрагента' });
  else if (!r.in_1c) s.push({ tone: 'info', text: 'Ждёт создания в 1С' });
  if (r.errors) s.push({ tone: 'bad', text: 'Ошибка обмена с 1С' });
  if (r.overdue && toCents(r.overdue) > 0n) s.push({ tone: 'bad', text: 'Просрочка оплаты' });
  if (r.next_action_date && r.next_action_date < today) s.push({ tone: 'bad', text: 'Действие просрочено' });
  if (r.waiting) s.push({ tone: 'warn', text: r.waiting === 1 ? 'Заказ ждёт подтверждения' : `Заказов ждут: ${r.waiting}` });
  if (r.next_action_date === today) s.push({ tone: 'warn', text: 'Действие на сегодня' });
  if (!isIdleStage(r.stage)) {
    if (r.days_since_order === null) s.push({ tone: 'warn', text: 'Заказов ещё не было' });
    else if (r.days_since_order > 30) s.push({ tone: 'warn', text: `Нет заказов ${r.days_since_order} дн.` });
  }
  const d = deltaPct(r.akb, r.akb_prev);
  if (d !== null && d <= -10) s.push({ tone: 'warn', text: `АКБ ${d.toLocaleString('ru-RU')}%` });
  if (r.akb === null && !isIdleStage(r.stage)) s.push({ tone: 'info', text: 'Нет данных АКБ' });
  if (!r.next_action && !isIdleStage(r.stage)) s.push({ tone: 'info', text: 'Нет следующего шага' });
  return s;
}

export const needsAttention = (r: SalesRow) => r.signals.some((s) => s.tone !== 'info');

/** История показателей за 12 месяцев до month включительно + первичные отгрузки. */
export async function territoryHistory(sql: Sql, tenantId: string, counterpartyId: string, month: string, currency: string) {
  const from = addMonths(month, -11);
  const next = addMonths(month, 1);
  const stats = await sql`
    with ts as ${statsSource(sql, tenantId)}
    select * from ts where counterparty_id = ${counterpartyId} and month >= ${from} and month <= ${month}`;
  const ship = await sql`
    select date_trunc('month', doc_date)::date as month, sum(amount) as amount from documents
    where counterparty_id = ${counterpartyId} and kind = 'shipment' and not deleted and currency = ${currency}
      and doc_date >= ${from} and doc_date < ${next}
    group by 1`;
  const byMonth = new Map(stats.map((s) => [monthKey(s.month), s]));
  const shipBy = new Map(ship.map((s) => [monthKey(s.month), String(s.amount)]));
  return Array.from({ length: 12 }, (_, i) => {
    const m = addMonths(from, i);
    const s = byMonth.get(m.slice(0, 7));
    const akb = s ? Number(s.akb) : null;
    const okb = s?.okb === null || s?.okb === undefined ? null : Number(s.okb);
    return {
      month: m,
      okb, akb,
      sellout: (s?.sellout_amount ?? null) as string | null,
      avg: s ? avgPerPoint(s.sellout_amount, akb) : null,
      coverage: okb && akb !== null ? Math.round((akb / okb) * 1000) / 10 : null,
      source: (s?.source ?? null) as string | null,
      comment: (s?.comment ?? null) as string | null,
      shipped: shipBy.get(m.slice(0, 7)) ?? null,
    };
  });
}

// ───────── Удаление контрагента (клиента или кандидата) ─────────

/** Префиксы кодов, которые завёл портал, а не 1С. */
const PORTAL_GUID = /^(report|manual|portal|price):/;

export type DeleteCheck = {
  /** Причины, по которым удалить нельзя (пусто — можно). */
  blockers: string[];
  /** Предупреждения для окна подтверждения. */
  warnings: string[];
};

/** Что мешает удалить контрагента и о чём предупредить. */
export async function deleteCheck(sql: Sql, tenantId: string, id: string): Promise<DeleteCheck | null> {
  const [cp] = await sql`
    select cp.name, cp.guid_1c, cp.sales_excluded,
      (select count(*) from orders o where o.counterparty_id = cp.id
         and o.status in ('submitted', 'needs_approval', 'confirmed', 'invoiced', 'shipped'))::int as open_orders,
      exists (select 1 from sales_lines s where s.counterparty_id = cp.id) as has_sales,
      exists (select 1 from balances b join contracts c on c.id = b.contract_id
              where c.counterparty_id = cp.id and (b.debt > 0 or b.advance > 0)) as has_balance,
      (select count(*) from profiles p where p.counterparty_id = cp.id and p.active)::int as users
    from counterparties cp where cp.id = ${id} and cp.tenant_id = ${tenantId} and not cp.deleted`;
  if (!cp) return null;
  const blockers: string[] = [];
  const warnings: string[] = [];
  if (cp.open_orders > 0) blockers.push(`заказы в работе (${cp.open_orders}) — сначала отклоните или закройте их`);
  if (cp.has_balance) blockers.push('ненулевое сальдо по договору (долг или аванс)');
  if (cp.has_sales && !cp.sales_excluded) {
    blockers.push(String(cp.guid_1c ?? '').startsWith('report:')
      ? 'есть история продаж — если это дубль, объедините его с клиентом («Отчёты → Данные и план»), иначе отметьте «Не учитывать»'
      : 'есть история продаж — отметьте «Не учитывать» в «Отчёты → Данные и план» или объедините дубль');
  }
  if (cp.guid_1c && !PORTAL_GUID.test(cp.guid_1c)) {
    warnings.push('Контрагент пришёл из 1С: если 1С пришлёт его снова при обмене, он вернётся. Пометьте его на удаление и в 1С.');
  }
  if (cp.users > 0) warnings.push(`Пользователи контрагента (${cp.users}) больше не смогут войти на портал.`);
  return { blockers, warnings };
}

/** Мягкое удаление: контрагент пропадает из воронки, справочника и отчётов-списков; данные остаются, можно восстановить. */
export async function deleteCounterparty(sql: Sql, tenantId: string, userId: string, id: string) {
  const check = await deleteCheck(sql, tenantId, id);
  if (!check) throw new PortalError('Контрагент не найден или уже удалён');
  if (check.blockers.length) throw new PortalError(`Удалить нельзя: ${check.blockers.join('; ')}`);
  return sql.begin(async (tx) => {
    const [cp] = await tx`
      update counterparties set deleted = true, updated_at = now()
      where id = ${id} and tenant_id = ${tenantId} and not deleted returning name`;
    if (!cp) throw new PortalError('Контрагент не найден или уже удалён');
    await tx`insert into crm_activities (tenant_id, counterparty_id, kind, body, created_by)
             values (${tenantId}, ${id}, 'stage', 'Контрагент удалён', ${userId})`;
    return cp.name as string;
  });
}

/** Вернуть удалённого контрагента. */
export async function restoreCounterparty(sql: Sql, tenantId: string, userId: string, id: string) {
  return sql.begin(async (tx) => {
    const [cp] = await tx`
      update counterparties set deleted = false, updated_at = now()
      where id = ${id} and tenant_id = ${tenantId} and deleted returning name`;
    if (!cp) throw new PortalError('Контрагент не найден');
    await tx`insert into crm_activities (tenant_id, counterparty_id, kind, body, created_by)
             values (${tenantId}, ${id}, 'stage', 'Контрагент восстановлен', ${userId})`;
    return cp.name as string;
  });
}
