// Оценка дистрибьюторов по шаблону директора по продажам («Оценка дистрибьюторов РК», 3 листа):
// анкета из 11 параметров → балл 0–100 по 7 критериям с весами → категория A/B/C/D → ранг в городе.
// Одна и та же функция считает и кандидатов, и действующих клиентов (по анкете «О бизнесе»).
import type { Sql } from '../db';
import { normName } from '../tabular';
import { PortalError } from './orders';
import { BUSINESS_FIELDS } from './profile';

type Actor = { user_id: string; tenant_id: string };
export type Biz = Record<string, unknown>;

// ───────── Критерии и настройки (лист «Настройка весов и шкалы») ─────────

export type CriterionKey = 'reps' | 'channels' | 'branches' | 'ka' | 'trucks' | 'delivery' | 'warehouse';
export type Criterion = {
  key: CriterionKey; label: string; weight: number; target: number | null; unit?: string; logic: string;
};

/** Значения по умолчанию — как в шаблоне. target = null: критерий оценивается по выбору из списка, норматив не нужен. */
export const CRITERIA: Criterion[] = [
  { key: 'reps', label: 'Торговая команда (всего ТП)', weight: 25, target: 40, unit: 'ТП',
    logic: 'Пропорционально общему штату ТП до целевого порога' },
  { key: 'channels', label: 'Покрытие каналов (KA + близкие и дальние регионы)', weight: 15, target: 15, unit: 'ТП',
    logic: 'ТП на сетях (KA) + ТП на близкие и дальние регионы, пропорционально до порога' },
  { key: 'branches', label: 'Филиалы и опер. склады в малых городах области', weight: 15, target: null,
    logic: 'Филиал или опер. склад = 100, только выездные маршруты или только город = 30' },
  { key: 'ka', label: 'Работа с ключевыми сетями (KA)', weight: 15, target: null,
    logic: 'Отдельный КАМ / отдел по сетям = 100, работают со сетями без КАМ = 60, не работают = 0' },
  { key: 'trucks', label: 'Автопарк доставки (машин)', weight: 15, target: 15, unit: 'машин',
    logic: 'Пропорционально общему количеству машин доставки до порога' },
  { key: 'delivery', label: 'Скорость доставки', weight: 10, target: null,
    logic: 'День в день / на следующий день = 100, через день = 75, по графику = 50' },
  { key: 'warehouse', label: 'Складские мощности (общая площадь)', weight: 5, target: 3000, unit: 'м²',
    logic: 'Пропорционально общей площади складов до порога' },
];

export type Weights = Record<CriterionKey, { weight: number; target: number | null }>;

export const CATEGORIES = [
  { cat: 'A', min: 80, label: 'Лидер рынка', hint: 'приоритетный партнёр', tone: 'ok' },
  { cat: 'B', min: 60, label: 'Сильный игрок', hint: 'рекомендуется к переговорам', tone: 'info' },
  { cat: 'C', min: 40, label: 'Средний уровень', hint: 'точечное покрытие', tone: 'warn' },
  { cat: 'D', min: 0, label: 'Слабый потенциал', hint: 'требует проверки', tone: 'bad' },
] as const;
export type Category = (typeof CATEGORIES)[number]['cat'];

export function categoryOf(score: number): Category {
  return CATEGORIES.find((c) => score >= c.min)!.cat;
}
export const CATEGORY_INFO = Object.fromEntries(CATEGORIES.map((c) => [c.cat, c])) as Record<Category, (typeof CATEGORIES)[number]>;

export async function getWeights(sql: Sql, tenantId: string): Promise<Weights> {
  const [row] = await sql`select criteria from scoring_settings where tenant_id = ${tenantId}`;
  const saved = (row?.criteria ?? {}) as Partial<Weights>;
  return Object.fromEntries(CRITERIA.map((c) => {
    const s = saved[c.key];
    return [c.key, { weight: s?.weight ?? c.weight, target: c.target === null ? null : (s?.target ?? c.target) }];
  })) as Weights;
}

export async function saveWeights(sql: Sql, user: Actor, form: FormData) {
  const out = {} as Weights;
  let sum = 0;
  for (const c of CRITERIA) {
    const w = Number(String(form.get(`w_${c.key}`) ?? '').replace(',', '.').trim());
    if (!Number.isFinite(w) || w < 0 || w > 100) throw new PortalError(`Вес «${c.label}» — число от 0 до 100`);
    let target: number | null = null;
    if (c.target !== null) {
      target = Number(String(form.get(`t_${c.key}`) ?? '').replace(/\s/g, '').replace(',', '.'));
      if (!Number.isFinite(target) || target <= 0) throw new PortalError(`Норматив «${c.label}» — число больше нуля`);
    }
    out[c.key] = { weight: Math.round(w * 10) / 10, target };
    sum += out[c.key].weight;
  }
  if (Math.abs(sum - 100) > 0.05) throw new PortalError(`Сумма весов должна быть 100%, сейчас ${sum.toLocaleString('ru-RU')}%`);
  await sql`
    insert into scoring_settings (tenant_id, criteria, updated_by) values (${user.tenant_id}, ${sql.json(out)}, ${user.user_id})
    on conflict (tenant_id) do update set criteria = excluded.criteria, updated_at = now(), updated_by = excluded.updated_by`;
}

export async function resetWeights(sql: Sql, user: Actor) {
  await sql`delete from scoring_settings where tenant_id = ${user.tenant_id}`;
}

// ───────── Расчёт ─────────

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const has = (b: Biz, keys: string[]) => keys.some((k) => b[k] !== undefined && b[k] !== null && b[k] !== '');

export const REP_KEYS = ['reps_ka', 'reps_bc', 'reps_osdo', 'reps_near', 'reps_far'];
export const TRUCK_KEYS = ['trucks_city', 'trucks_near', 'trucks_far'];
export const WH_KEYS = ['wh_frozen_m2', 'warehouse_cold_m2', 'warehouse_dry_m2'];

/** Итоги, которые в шаблоне считаются формулой: всего ТП, всего машин, общая площадь складов. null — ничего не заполнено. */
export function totals(b: Biz) {
  const sum = (keys: string[]) => (has(b, keys) ? keys.reduce((s, k) => s + n(b[k]), 0) : null);
  return { reps: sum(REP_KEYS), trucks: sum(TRUCK_KEYS), warehouse: sum(WH_KEYS) };
}

export type ScorePart = { key: CriterionKey; ratio: number; points: number; value: string };
export type Score = { total: number; category: Category; parts: ScorePart[] };

const BRANCH_RATIO: Record<string, number> = { full: 1, ops: 1, routes: 0.3, city: 0.3 };
const KA_RATIO: Record<string, number> = { kam: 1, all: 0.6, partial: 0.6, none: 0 };
const DELIVERY_RATIO: Record<string, number> = { same_day: 1, next_day: 1, every_other: 0.75, twice_week: 0.5, weekly: 0.5 };

/** Балл 0–100 с точностью 0,1. null — в анкете нет ни одного оцениваемого параметра. */
export function scoreOf(b: Biz, w: Weights): Score | null {
  const t = totals(b);
  const scored = [...REP_KEYS, ...TRUCK_KEYS, ...WH_KEYS, 'branches_kind', 'ka_work', 'delivery_mode'];
  if (!has(b, scored)) return null;
  const prop = (v: number | null, target: number | null) => (v === null || !target ? 0 : Math.min(1, v / target));
  const choice = (map: Record<string, number>, key: string) => map[String(b[key] ?? '')] ?? 0;
  const label = (key: string) => businessChoiceLabel(key, b[key]) || '—';
  const fmt = (v: number | null, unit = '') => (v === null ? '—' : `${v.toLocaleString('ru-RU')}${unit ? ` ${unit}` : ''}`);
  const channels = has(b, ['reps_ka', 'reps_near', 'reps_far']) ? n(b.reps_ka) + n(b.reps_near) + n(b.reps_far) : null;

  const raw: Record<CriterionKey, [number, string]> = {
    reps: [prop(t.reps, w.reps.target), fmt(t.reps, 'ТП')],
    channels: [prop(channels, w.channels.target), fmt(channels, 'ТП')],
    branches: [choice(BRANCH_RATIO, 'branches_kind'), label('branches_kind')],
    ka: [choice(KA_RATIO, 'ka_work'), label('ka_work')],
    trucks: [prop(t.trucks, w.trucks.target), fmt(t.trucks, 'машин')],
    delivery: [choice(DELIVERY_RATIO, 'delivery_mode'), label('delivery_mode')],
    warehouse: [prop(t.warehouse, w.warehouse.target), fmt(t.warehouse, 'м²')],
  };
  const parts = CRITERIA.map((c) => {
    const [ratio, value] = raw[c.key];
    return { key: c.key, ratio, value, points: Math.round(ratio * w[c.key].weight * 10) / 10 };
  });
  const total = Math.round(CRITERIA.reduce((s, c) => s + raw[c.key][0] * w[c.key].weight, 0) * 10) / 10;
  return { total, category: categoryOf(total), parts };
}

/** Ранг в группе: 1 + число участников с баллом строго выше (как СЧЁТЕСЛИ в шаблоне; равные делят место). */
export function rankIn(score: number | null, all: (number | null)[]): number | null {
  if (score === null) return null;
  return all.filter((s) => s !== null && s > score).length + 1;
}

// Подписи вариантов — из анкеты «О бизнесе» (профиль), чтобы был один источник.
export function businessChoiceLabel(key: string, v: unknown): string {
  const f = BUSINESS_FIELDS.find((x) => x.key === key);
  if (!f?.options || v === undefined || v === null || v === '') return '';
  return f.options.find(([k]) => k === v)?.[1] ?? String(v);
}

// ───────── Кандидаты и клиенты в рейтинге ─────────

/** Города из шаблона — подсказка в поле «Город». */
export const CITIES = [
  'Алматы', 'Астана', 'Шымкент', 'Караганда', 'Актобе', 'Атырау', 'Актау', 'Уральск', 'Костанай', 'Павлодар',
  'Усть-Каменогорск', 'Семей', 'Кокшетау', 'Тараз', 'Кызылорда',
];

export type Rated = {
  id: string; kind: 'candidate' | 'client'; city: string; name: string; stage: string;
  business: Biz; contacts: string | null; notes: string | null;
  score: Score | null; rank: number | null;
};

/** Кандидаты (контрагенты портала до подписания договора) и, по желанию, клиенты с заполненной анкетой:
 *  балл и ранг в своём городе (город = территория в CRM). */
export async function ratedList(sql: Sql, tenantId: string, w: Weights, withClients: boolean): Promise<Rated[]> {
  const raw = await sql`
    select cp.id, cp.name, cp.client_since is not null as is_client,
           coalesce(nullif(trim(a.territory), ''), 'Город не указан') as city,
           coalesce(a.stage, case when cp.client_since is null then 'lead' else 'active' end) as stage,
           coalesce(p.business, '{}'::jsonb) as business, a.contacts, a.notes
    from counterparties cp
    left join crm_accounts a on a.counterparty_id = cp.id
    left join counterparty_profiles p on p.counterparty_id = cp.id
    where cp.tenant_id = ${tenantId} and not cp.deleted
      and (cp.client_since is null ${withClients ? sql`or p.business <> '{}'::jsonb` : sql``})`;
  const rows: Rated[] = raw.map((r) => ({
    id: r.id, kind: r.is_client ? 'client' : 'candidate', city: r.city, name: r.name, stage: r.stage,
    business: r.business as Biz, contacts: r.contacts, notes: r.notes, score: null, rank: null,
  }));
  for (const r of rows) r.score = scoreOf(r.business, w);
  const byCity = new Map<string, Rated[]>();
  for (const r of rows) {
    const k = normName(r.city);
    byCity.set(k, [...(byCity.get(k) ?? []), r]);
  }
  for (const group of byCity.values()) {
    // Отказавшие кандидаты остаются в списке, но в ранге не участвуют.
    const scores = group.map((r) => (r.stage === 'declined' ? null : r.score?.total ?? null));
    for (const r of group) r.rank = r.stage === 'declined' ? null : rankIn(r.score?.total ?? null, scores);
  }
  return rows;
}

// ───────── Объединение кандидата с клиентом ─────────

const LEGAL_FORM = /^(тоо|ип|ао|ооо|чп|кх|пк|too|llp|ip)\s+|\s+(тоо|ип|ао|ооо|llp)$/;

/** Название без формы собственности и знаков: «ТОО "Бали-2009"» и «Бали 2009» совпадают. */
export function coreName(s: string): string {
  let n = normName(s).replace(/[.,()\-–—_/]/g, ' ').replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 3; i++) n = n.replace(LEGAL_FORM, '').trim();
  return n;
}

/** Кандидат оказался действующим клиентом: журнал, контакты, заметки, анкета (если у клиента пусто), файлы, доступ
 *  и черновики договоров переходят к клиенту, кандидат удаляется. */
export async function mergeCandidate(sql: Sql, tenantId: string, userId: string, candidateId: string, clientId: string) {
  return sql.begin(async (tx) => {
    const [cand] = await tx`
      select id, name from counterparties
      where id = ${candidateId} and tenant_id = ${tenantId} and not deleted and source = 'portal' and guid_1c is null and client_since is null
      for update`;
    if (!cand) throw new PortalError('Объединить можно только кандидата');
    const [client] = await tx`
      select id, name from counterparties where id = ${clientId} and tenant_id = ${tenantId} and not deleted and client_since is not null`;
    if (!client) throw new PortalError('Клиент не найден');

    const [ca] = await tx`select * from crm_accounts where counterparty_id = ${candidateId}`;
    if (ca) {
      await tx`
        insert into crm_accounts (counterparty_id, tenant_id, stage, territory, owner_user_id, next_action, next_action_date, contacts, notes, updated_by)
        values (${clientId}, ${tenantId}, 'active', ${ca.territory}, ${ca.owner_user_id}, ${ca.next_action}, ${ca.next_action_date}, ${ca.contacts}, ${ca.notes}, ${userId})
        on conflict (counterparty_id) do update set
          territory = coalesce(crm_accounts.territory, excluded.territory),
          owner_user_id = coalesce(crm_accounts.owner_user_id, excluded.owner_user_id),
          next_action = coalesce(crm_accounts.next_action, excluded.next_action),
          next_action_date = coalesce(crm_accounts.next_action_date, excluded.next_action_date),
          contacts = coalesce(crm_accounts.contacts, excluded.contacts),
          notes = case when crm_accounts.notes is null then excluded.notes
                       when excluded.notes is null then crm_accounts.notes
                       else crm_accounts.notes || E'\n' || excluded.notes end,
          updated_by = excluded.updated_by, updated_at = now()`;
    }
    const [cp] = await tx`select business from counterparty_profiles where counterparty_id = ${candidateId}`;
    if (cp && cp.business && Object.keys(cp.business).length) {
      await tx`
        insert into counterparty_profiles (counterparty_id, tenant_id, business, updated_by)
        values (${clientId}, ${tenantId}, ${cp.business}, ${userId})
        on conflict (counterparty_id) do update set business = excluded.business, updated_by = excluded.updated_by, updated_at = now()
          where counterparty_profiles.business = '{}'::jsonb`;
    }
    await tx`update crm_activities set counterparty_id = ${clientId} where counterparty_id = ${candidateId}`;
    await tx`update change_log set counterparty_id = ${clientId} where counterparty_id = ${candidateId}`;
    await tx`update counterparty_files set counterparty_id = ${clientId} where counterparty_id = ${candidateId}`;
    await tx`update contract_drafts set counterparty_id = ${clientId} where counterparty_id = ${candidateId} and status <> 'signed'`;
    await tx`update profiles set counterparty_id = ${clientId} where counterparty_id = ${candidateId}`;
    await tx`update counterparties set deleted = true, updated_at = now() where id = ${candidateId}`;
    await tx`insert into crm_activities (tenant_id, counterparty_id, kind, body, created_by)
             values (${tenantId}, ${clientId}, 'stage', ${`Объединён с кандидатом «${cand.name}»: оценка и журнал перенесены`}, ${userId})`;
    return { candidate: cand.name as string, client: client.name as string };
  });
}
