// Оценка дистрибьюторов по шаблону директора по продажам («Оценка дистрибьюторов РК», 3 листа):
// анкета из 11 параметров → балл 0–100 по 7 критериям с весами → категория A/B/C/D → ранг в городе.
// Одна и та же функция считает и кандидатов, и действующих клиентов (по анкете «О бизнесе»).
import type { Sql } from '../db';
import { normName, readTable, TableError, type Cell } from '../tabular';
import { PortalError } from './orders';
import { BUSINESS_FIELDS, parseBusiness } from './profile';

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

// ───────── Кандидаты ─────────

export const CANDIDATE_STATUSES = ['new', 'talks', 'monitoring', 'declined', 'connected'] as const;
export const CANDIDATE_STATUS: Record<string, string> = {
  new: 'Новый', talks: 'Переговоры', monitoring: 'Мониторинг', declined: 'Отказ', connected: 'Подключён',
};
export const CANDIDATE_TONE: Record<string, string> = { new: '', talks: 'info', monitoring: 'warn', declined: 'bad', connected: 'ok' };

/** Города из шаблона — подсказка в поле «Город». */
export const CITIES = [
  'Алматы', 'Астана', 'Шымкент', 'Караганда', 'Актобе', 'Атырау', 'Актау', 'Уральск', 'Костанай', 'Павлодар',
  'Усть-Каменогорск', 'Семей', 'Кокшетау', 'Тараз', 'Кызылорда',
];

const text = (form: FormData, key: string, max: number) => String(form.get(key) ?? '').trim().slice(0, max) || null;
const UUID = /^[0-9a-f-]{36}$/i;

/** Создаёт или обновляет кандидата. Возвращает id. */
export async function saveCandidate(sql: Sql, user: Actor, form: FormData): Promise<string> {
  const id = String(form.get('id') ?? '');
  const city = text(form, 'city', 80);
  const name = text(form, 'name', 200);
  if (!city) throw new PortalError('Укажите город');
  if (!name) throw new PortalError('Укажите название дистрибьютора');
  const status = String(form.get('status') ?? 'new');
  if (!(CANDIDATE_STATUSES as readonly string[]).includes(status)) throw new PortalError('Неизвестный статус');
  const cpRaw = String(form.get('counterparty_id') ?? '');
  let cpId: string | null = null;
  if (cpRaw) {
    if (!UUID.test(cpRaw)) throw new PortalError('Контрагент не найден');
    const [cp] = await sql`select id from counterparties where id = ${cpRaw} and tenant_id = ${user.tenant_id} and not deleted`;
    if (!cp) throw new PortalError('Контрагент не найден');
    cpId = cpRaw;
  }
  const business = parseBusiness(form);
  const contacts = text(form, 'contacts', 1000);
  const comment = text(form, 'comment', 3000);

  const [dup] = await sql`
    select id from distributor_candidates
    where tenant_id = ${user.tenant_id} and lower(city) = lower(${city}) and lower(name) = lower(${name})
      ${UUID.test(id) ? sql`and id <> ${id}` : sql``}`;
  if (dup) throw new PortalError(`«${name}» в городе ${city} уже есть в списке`);

  let savedId: string;
  if (UUID.test(id)) {
    const rows = await sql`
      update distributor_candidates set city = ${city}, name = ${name}, status = ${status}, business = ${sql.json(business)},
        contacts = ${contacts}, comment = ${comment}, counterparty_id = ${cpId}, updated_by = ${user.user_id}, updated_at = now()
      where id = ${id} and tenant_id = ${user.tenant_id} returning id`;
    if (!rows.length) throw new PortalError('Кандидат не найден');
    savedId = id;
  } else {
    const [row] = await sql`
      insert into distributor_candidates (tenant_id, city, name, status, business, contacts, comment, counterparty_id, created_by, updated_by)
      values (${user.tenant_id}, ${city}, ${name}, ${status}, ${sql.json(business)}, ${contacts}, ${comment}, ${cpId}, ${user.user_id}, ${user.user_id})
      returning id`;
    savedId = row.id;
  }
  // Подключённый кандидат: если клиент ещё не заполнил анкету «О бизнесе», переносим ответы туда.
  if (cpId && status === 'connected' && Object.keys(business).length) {
    await sql`
      insert into counterparty_profiles (counterparty_id, tenant_id, business, updated_by)
      values (${cpId}, ${user.tenant_id}, ${sql.json(business)}, ${user.user_id})
      on conflict (counterparty_id) do update set business = excluded.business, updated_by = excluded.updated_by, updated_at = now()
      where counterparty_profiles.business = '{}'::jsonb`;
  }
  return savedId;
}

export async function deleteCandidate(sql: Sql, user: Actor, id: string) {
  if (!UUID.test(id)) throw new PortalError('Кандидат не найден');
  const rows = await sql`delete from distributor_candidates where id = ${id} and tenant_id = ${user.tenant_id} returning id`;
  if (!rows.length) throw new PortalError('Кандидат не найден');
}

export type Rated = {
  id: string; kind: 'candidate' | 'client'; city: string; name: string; status: string | null;
  business: Biz; contacts: string | null; comment: string | null; counterparty_id: string | null;
  score: Score | null; rank: number | null; updated_at: string;
};

/** Кандидаты (и по желанию действующие клиенты с заполненной анкетой) с баллом и рангом в своём городе. */
export async function ratedList(sql: Sql, tenantId: string, w: Weights, withClients: boolean): Promise<Rated[]> {
  const cands = await sql`
    select id, city, name, status, business, contacts, comment, counterparty_id, updated_at
    from distributor_candidates where tenant_id = ${tenantId}`;
  const clients = withClients ? await sql`
    select c.id, coalesce(nullif(trim(a.territory), ''), 'Город не указан') as city, c.name, p.business, p.updated_at
    from counterparties c
    join counterparty_profiles p on p.counterparty_id = c.id and p.business <> '{}'::jsonb
    left join crm_accounts a on a.counterparty_id = c.id
    where c.tenant_id = ${tenantId} and not c.deleted
      and not exists (select 1 from distributor_candidates d where d.counterparty_id = c.id and d.tenant_id = ${tenantId})` : [];
  const rows: Rated[] = [
    ...cands.map((r) => ({
      id: r.id, kind: 'candidate' as const, city: r.city, name: r.name, status: r.status, business: r.business as Biz,
      contacts: r.contacts, comment: r.comment, counterparty_id: r.counterparty_id, score: null, rank: null, updated_at: r.updated_at,
    })),
    ...clients.map((r) => ({
      id: r.id, kind: 'client' as const, city: r.city, name: r.name, status: null, business: r.business as Biz,
      contacts: null, comment: null, counterparty_id: r.id, score: null, rank: null, updated_at: r.updated_at,
    })),
  ];
  for (const r of rows) r.score = scoreOf(r.business, w);
  const byCity = new Map<string, Rated[]>();
  for (const r of rows) {
    const k = normName(r.city);
    byCity.set(k, [...(byCity.get(k) ?? []), r]);
  }
  for (const group of byCity.values()) {
    const scores = group.map((r) => r.score?.total ?? null);
    for (const r of group) r.rank = rankIn(r.score?.total ?? null, scores);
  }
  return rows;
}

// ───────── Загрузка Excel по шаблону «Оценка дистрибьюторов» ─────────

const HEADERS: Record<string, (h: string) => boolean> = {
  city: (h) => h === 'город',
  name: (h) => h.includes('название дистрибьютора') || h === 'дистрибьютор',
  portfolio: (h) => h.startsWith('1. товары') || h.includes('товары в портфеле'),
  teams: (h) => h.includes('кол-во команд') || h.startsWith('2. кол'),
  reps_ka: (h) => h.startsWith('4.1'),
  reps_bc: (h) => h.startsWith('4.2'),
  reps_osdo: (h) => h.startsWith('4.3'),
  reps_near: (h) => h.startsWith('4.4'),
  reps_far: (h) => h.startsWith('4.5'),
  branches: (h) => h.startsWith('5. филиалы') || h.startsWith('5.'),
  ka: (h) => h.startsWith('6.'),
  trucks_city: (h) => h.startsWith('7.1'),
  trucks_near: (h) => h.startsWith('7.2'),
  trucks_far: (h) => h.startsWith('7.3'),
  delivery: (h) => h.startsWith('8.'),
  wh_frozen_m2: (h) => h.startsWith('9.1'),
  warehouse_cold_m2: (h) => h.startsWith('9.2'),
  warehouse_dry_m2: (h) => h.startsWith('9.3'),
  contacts: (h) => h.startsWith('10.'),
  comment: (h) => h.startsWith('11.'),
};

const str = (c: Cell | undefined) => (c === null || c === undefined ? '' : String(c).trim());
function int(c: Cell | undefined): number | null {
  const s = str(c).replace(/\s/g, '').replace(',', '.');
  if (!s) return null;
  const v = Number(s);
  return Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
}

/** «Да (полноценный филиал) в Таразе» → вид + где. Текст, которого нет в списке, сохраняется в «где». */
function parseBranches(s: string): { kind: string | null; where: string } {
  const lower = s.toLowerCase();
  const known: [string, string][] = [
    ['да (полноценный филиал)', 'full'], ['да (опер. склад / кросс-докинг)', 'ops'],
    ['нет (только выездные маршруты)', 'routes'], ['нет (только город)', 'city'],
  ];
  for (const [label, kind] of known) if (lower.startsWith(label)) return { kind, where: s.slice(label.length).trim() };
  if (!s) return { kind: null, where: '' };
  if (lower.startsWith('да')) return { kind: lower.includes('склад') ? 'ops' : 'full', where: s };
  if (lower.includes('выезд') || lower.includes('маршрут')) return { kind: 'routes', where: s };
  return { kind: 'city', where: s };
}

/** «Как и с кем работают с KA» (свободный текст) → вариант анкеты. */
function parseKa(s: string): string | null {
  const l = s.toLowerCase();
  if (!l) return null;
  if (/выделен|отдел|кам\b|kam/.test(l)) return 'kam';
  if (/^не работа|не работают|нет$/.test(l)) return 'none';
  if (/всеми|свеми|все /.test(l)) return 'all';
  return 'partial';
}

const DELIVERY_BY_LABEL: Record<string, string> = {
  'день в день': 'same_day', 'на следующий день': 'next_day', 'через день': 'every_other',
  '2 раза в неделю': 'twice_week', 'по графику (1 раз в неделю)': 'weekly', 'по графику': 'weekly',
};

export type CandidateImport = { created: number; updated: number; skipped: string[] };

/** Лист «Оценка дистрибьюторов»: строка заголовков с колонками «Город» и «Название дистрибьютора», ниже — кандидаты.
 *  Пустые строки-заготовки (без названия) пропускаются. Совпадение «город + название» — обновление. */
export async function importCandidates(sql: Sql, user: Actor, form: FormData): Promise<CandidateImport> {
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) throw new PortalError('Выберите файл');
  let grid;
  try { grid = await readTable(file); } catch (e) {
    if (e instanceof TableError) throw new PortalError(e.message);
    throw e;
  }
  const head = (() => {
    for (let r = 0; r < Math.min(grid.length, 15); r++) {
      const idx: Record<string, number> = {};
      (grid[r] ?? []).forEach((c, i) => {
        if (c === null) return;
        const h = normName(String(c));
        for (const k of Object.keys(HEADERS)) if (idx[k] === undefined && HEADERS[k](h)) { idx[k] = i; break; }
      });
      if (idx.city !== undefined && idx.name !== undefined) return { row: r, idx };
    }
    return null;
  })();
  if (!head) throw new PortalError('Не нашли строку заголовков с колонками «Город» и «Название дистрибьютора» — загрузите лист по шаблону «Оценка дистрибьюторов»');
  const at = (row: Cell[], k: string) => (head.idx[k] === undefined ? undefined : row[head.idx[k]]);

  const res: CandidateImport = { created: 0, updated: 0, skipped: [] };
  for (let r = head.row + 1; r < grid.length; r++) {
    const row = grid[r] ?? [];
    const city = str(at(row, 'city'));
    const name = str(at(row, 'name'));
    if (!name) continue;
    if (!city) { res.skipped.push(`строка ${r + 1}: нет города`); continue; }

    const b: Record<string, string | number> = {};
    const setInt = (k: string) => { const v = int(at(row, k)); if (v !== null) b[k] = v; };
    const setText = (k: string, v: string, max = 2000) => { if (v) b[k] = v.slice(0, max); };
    setText('portfolio', str(at(row, 'portfolio')));
    for (const k of ['teams', ...REP_KEYS, ...TRUCK_KEYS, ...WH_KEYS]) setInt(k);
    const br = parseBranches(str(at(row, 'branches')));
    if (br.kind) b.branches_kind = br.kind;
    setText('branches', br.where);
    const kaText = str(at(row, 'ka'));
    const ka = parseKa(kaText);
    if (ka) b.ka_work = ka;
    setText('ka_details', kaText, 300);
    const delText = str(at(row, 'delivery'));
    const del = DELIVERY_BY_LABEL[delText.toLowerCase()];
    if (del) b.delivery_mode = del;
    let comment = str(at(row, 'comment'));
    if (delText && !del) comment = [comment, `Доставка: ${delText}`].filter(Boolean).join('\n');
    const contacts = str(at(row, 'contacts')).slice(0, 1000) || null;

    const [old] = await sql`
      select id from distributor_candidates
      where tenant_id = ${user.tenant_id} and lower(city) = lower(${city}) and lower(name) = lower(${name})`;
    if (old) {
      await sql`
        update distributor_candidates set business = ${sql.json(b)}, contacts = coalesce(${contacts}, contacts),
          comment = coalesce(${comment.slice(0, 3000) || null}, comment), updated_by = ${user.user_id}, updated_at = now()
        where id = ${old.id}`;
      res.updated++;
    } else {
      await sql`
        insert into distributor_candidates (tenant_id, city, name, business, contacts, comment, created_by, updated_by)
        values (${user.tenant_id}, ${city.slice(0, 80)}, ${name.slice(0, 200)}, ${sql.json(b)}, ${contacts},
                ${comment.slice(0, 3000) || null}, ${user.user_id}, ${user.user_id})`;
      res.created++;
    }
  }
  if (!res.created && !res.updated && !res.skipped.length) throw new PortalError('В файле нет строк с названием дистрибьютора');
  return res;
}
