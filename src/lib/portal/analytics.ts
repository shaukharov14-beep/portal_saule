// Аналитика продаж для дашборда менеджера.
//
// Правила (согласованы с коммерческим директором):
// • Факт продаж (sell-in) — реализации из 1С; для месяцев до портала — загруженная история (она важнее реализаций за тот же месяц).
// • План контрагенту на месяц = факт того же месяца прошлого года × (1 + прирост %). Прирост по умолчанию 20%.
// • Себестоимость — загружаемый файл по SKU (₸ за единицу без НДС), берётся действующая на дату реализации.
// • Рентабельность продаж = (выручка − себестоимость − маркетинговые затраты) / выручка.
// • Возврат на маркетинг (ROI) = (прирост объёма к прошлому году × маржа на кг − маркетинговые затраты) / затраты.
//   ROI факт — за выбранный период по потраченным суммам; ROI план — на год: плановый прирост против всего бюджета.
import type { Sql } from '../db';
import { normName, readTable, TableError, toDecimal, toMonth, findHeader, monthByName, type Grid } from '../tabular';
import { salesRows } from './crm';
import { rebuildFromExchange } from './dailysales';
import { PortalError } from './orders';

type Actor = { user_id: string; tenant_id: string };

export type Settings = { plan_growth_pct: number; amounts_include_vat: boolean };

export async function getSettings(sql: Sql, tenantId: string): Promise<Settings> {
  const [r] = await sql`select plan_growth_pct, amounts_include_vat from analytics_settings where tenant_id = ${tenantId}`;
  return r ? { plan_growth_pct: Number(r.plan_growth_pct), amounts_include_vat: r.amounts_include_vat } : { plan_growth_pct: 20, amounts_include_vat: true };
}

export async function saveSettings(sql: Sql, user: Actor, form: FormData) {
  const g = toDecimal(String(form.get('plan_growth_pct') ?? ''));
  if (g === null || Number(g) < -100 || Number(g) > 1000) throw new PortalError('Прирост плана укажите числом, например 20');
  const vat = form.get('amounts_include_vat') === 'on';
  await sql`
    insert into analytics_settings (tenant_id, plan_growth_pct, amounts_include_vat, updated_at, updated_by)
    values (${user.tenant_id}, ${g}, ${vat}, now(), ${user.user_id})
    on conflict (tenant_id) do update set plan_growth_pct = excluded.plan_growth_pct,
      amounts_include_vat = excluded.amounts_include_vat, updated_at = now(), updated_by = excluded.updated_by`;
}

// ───────── Загрузка себестоимости ─────────

export type ImportResult = { saved: number; skipped: string[] };

function fileOf(form: FormData): File {
  const f = form.get('file');
  if (!(f instanceof File) || f.size === 0) throw new PortalError('Выберите файл');
  return f;
}

async function grid(form: FormData): Promise<Grid> {
  try {
    return await readTable(fileOf(form));
  } catch (e) {
    if (e instanceof TableError) throw new PortalError(e.message);
    throw e;
  }
}

const cellText = (c: unknown) => (c === null || c === undefined ? '' : String(c).trim());

export async function importCosts(sql: Sql, user: Actor, form: FormData): Promise<ImportResult> {
  const validFrom = String(form.get('valid_from') ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(validFrom)) throw new PortalError('Укажите дату, с которой действует себестоимость');
  const g = await grid(form);
  const head = findHeader(g, {
    sku: (h) => /артикул|^sku|^код|штрихкод|barcode/.test(h),
    name: (h) => /номенклатур|наименован|товар|продукц/.test(h),
    cost: (h) => /себестоим|^cost|^стоимост/.test(h),
  }, ['cost'], (idx) => idx.sku !== undefined || idx.name !== undefined);
  if (!head) {
    throw new PortalError('Не нашёл заголовки: нужны колонки «Артикул» (или «Наименование») и «Себестоимость»');
  }

  const products = await sql`select id, guid_1c, sku, barcode, name from products where tenant_id = ${user.tenant_id}`;
  const byCode = new Map<string, string>();
  const byName = new Map<string, string>();
  for (const p of products) {
    for (const code of [p.sku, p.guid_1c, p.barcode]) if (code) byCode.set(normName(code), p.id);
    byName.set(normName(p.name), p.id);
  }

  const rows = new Map<string, string>();
  const skipped: string[] = [];
  for (let r = head.row + 1; r < g.length; r++) {
    const row = g[r] ?? [];
    const code = head.idx.sku !== undefined ? cellText(row[head.idx.sku]) : '';
    const name = head.idx.name !== undefined ? cellText(row[head.idx.name]) : '';
    const rawCost = row[head.idx.cost] ?? null;
    if (!code && !name && rawCost === null) continue;
    const label = code || name || `строка ${r + 1}`;
    const cost = toDecimal(rawCost);
    if (cost === null || Number(cost) < 0) { skipped.push(`${label}: себестоимость не число`); continue; }
    const id = (code && byCode.get(normName(code))) || (name && byName.get(normName(name)));
    if (!id) { skipped.push(`${label}: товар не найден в справочнике`); continue; }
    rows.set(id, cost);
  }
  if (rows.size === 0) throw new PortalError(`Ни одна строка не загружена. ${skipped.slice(0, 5).join('; ')}`);

  await sql.begin(async (tx) => {
    for (const [productId, cost] of rows) {
      await tx`
        insert into product_costs (tenant_id, product_id, valid_from, cost, uploaded_by)
        values (${user.tenant_id}, ${productId}, ${validFrom}, ${cost}, ${user.user_id})
        on conflict (tenant_id, product_id, valid_from) do update set cost = excluded.cost,
          uploaded_by = excluded.uploaded_by, uploaded_at = now()`;
    }
  });
  return { saved: rows.size, skipped };
}

// ───────── Загрузка истории продаж ─────────

export async function importHistory(sql: Sql, user: Actor, form: FormData): Promise<ImportResult> {
  const year = Number(form.get('year'));
  let unitTons = String(form.get('unit') ?? 'tons') === 'tons';
  const g = await grid(form);

  const cps = await sql`select id, guid_1c, bin, name from counterparties where tenant_id = ${user.tenant_id} and not deleted`;
  const byKey = new Map<string, string>();
  for (const c of cps) {
    if (c.bin) byKey.set(c.bin.replace(/\D/g, ''), c.id);
    if (c.guid_1c) byKey.set(normName(c.guid_1c), c.id);
    byKey.set(normName(c.name), c.id);
  }
  const findCp = (v: string) => byKey.get(v.replace(/\D/g, '').length === 12 ? v.replace(/\D/g, '') : normName(v));

  // Длинный формат: Контрагент | Месяц | Вес | Сумма. Широкий: Контрагент | январь | февраль | … (вес за месяц года из формы).
  const long = findHeader(g, {
    cp: (h) => /контрагент|клиент|покупател|дистриб|^бин/.test(h),
    month: (h) => /^месяц|^период|^дата/.test(h),
    kg: (h) => /^вес|^кг|^тонн|^тн|^объем/.test(h),
    amount: (h) => /^сумма|выручк/.test(h),
  }, ['cp', 'month', 'kg']);

  const rows = new Map<string, { cp: string; month: string; kg: string; amount: string | null }>();
  const skipped: string[] = [];
  const toKg = (raw: string) => (unitTons ? String(Math.round(Number(raw) * 1000 * 1000) / 1000) : raw);
  const put = (label: string, cpRaw: string, month: string | null, kgCell: unknown, amountCell: unknown) => {
    const cp = findCp(cpRaw);
    if (!cp) { skipped.push(`${label}: контрагент «${cpRaw}» не найден`); return; }
    if (!month) { skipped.push(`${label}: не понял месяц`); return; }
    const kg = toDecimal(kgCell as never);
    if (kg === null || Number(kg) < 0) { skipped.push(`${label}: вес не число`); return; }
    const amount = amountCell === undefined ? null : toDecimal(amountCell as never);
    const key = `${cp}|${month}`;
    const prev = rows.get(key);
    // Несколько строк одного контрагента за месяц (например, вафли и печенье) складываются.
    const sumKg = prev ? String(Number(prev.kg) + Number(toKg(kg))) : toKg(kg);
    const sumAmount = prev?.amount != null || amount != null ? String(Number(prev?.amount ?? 0) + Number(amount ?? 0)) : null;
    rows.set(key, { cp, month, kg: sumKg, amount: sumAmount });
  };

  if (long) {
    // Единица из заголовка колонки веса важнее выбора в форме.
    const h = normName(String(g[long.row][long.idx.kg] ?? ''));
    if (/тонн|(^|[^а-я])тн([^а-я]|$)/.test(h)) unitTons = true;
    else if (/кг/.test(h)) unitTons = false;
    for (let r = long.row + 1; r < g.length; r++) {
      const row = g[r] ?? [];
      const cpRaw = cellText(row[long.idx.cp]);
      if (!cpRaw) continue;
      const kgCell = row[long.idx.kg] ?? null;
      if (kgCell === null) continue;
      put(`строка ${r + 1}`, cpRaw, toMonth(row[long.idx.month] ?? null, year || undefined), kgCell,
        long.idx.amount !== undefined ? row[long.idx.amount] ?? null : undefined);
    }
  } else {
    if (!(year >= 2000 && year <= 2100)) throw new PortalError('Для таблицы с месяцами в колонках укажите год');
    let headRow = -1;
    let cpCol = -1;
    const monthCols: [number, number][] = [];
    for (let r = 0; r < Math.min(g.length, 15) && headRow < 0; r++) {
      const cols: [number, number][] = [];
      let cpc = -1;
      (g[r] ?? []).forEach((c, i) => {
        if (c === null) return;
        const h = normName(String(c));
        if (cpc < 0 && /контрагент|клиент|покупател|дистриб/.test(h)) cpc = i;
        const m = monthByName(h);
        if (m && !cols.some(([, mm]) => mm === m)) cols.push([i, m]);
      });
      if (cpc >= 0 && cols.length >= 1) { headRow = r; cpCol = cpc; monthCols.push(...cols); }
    }
    if (headRow < 0) {
      throw new PortalError('Не нашёл заголовки: нужна колонка «Контрагент» и либо «Месяц» и «Вес», либо колонки с названиями месяцев');
    }
    for (let r = headRow + 1; r < g.length; r++) {
      const row = g[r] ?? [];
      const cpRaw = cellText(row[cpCol]);
      if (!cpRaw || /^итог/i.test(cpRaw)) continue;
      for (const [col, m] of monthCols) {
        const v = row[col] ?? null;
        if (v === null) continue;
        put(`строка ${r + 1}`, cpRaw, `${year}-${String(m).padStart(2, '0')}-01`, v, undefined);
      }
    }
  }
  if (rows.size === 0) throw new PortalError(`Ни одна строка не загружена. ${skipped.slice(0, 5).join('; ')}`);

  await sql.begin(async (tx) => {
    for (const x of rows.values()) {
      await tx`
        insert into sales_history (tenant_id, counterparty_id, month, weight_kg, amount_kzt, uploaded_by)
        values (${user.tenant_id}, ${x.cp}, ${x.month}, ${x.kg}, ${x.amount}, ${user.user_id})
        on conflict (tenant_id, counterparty_id, month) do update set weight_kg = excluded.weight_kg,
          amount_kzt = excluded.amount_kzt, uploaded_by = excluded.uploaded_by, uploaded_at = now()`;
    }
  });
  return { saved: rows.size, skipped: [...new Set(skipped)] };
}

export async function clearHistoryYear(sql: Sql, user: Actor, year: number) {
  if (!(year >= 2000 && year <= 2100)) throw new PortalError('Год указан с ошибкой');
  await sql`delete from sales_history where tenant_id = ${user.tenant_id}
    and month >= ${`${year}-01-01`} and month < ${`${year + 1}-01-01`}`;
  // Отчёты 1С за год снимаются; продажи по обмену (реализации) за год пересобираются.
  await rebuildFromExchange(sql, user.tenant_id, `${year}-01-01`, `${year}-12-31`, true);
}

// ───────── Маркетинговые затраты ─────────

export const EXPENSE_KINDS: Record<string, string> = {
  bonus: 'Бонус / ретро-бонус',
  listing: 'Листинг, вход в сеть',
  promo: 'Промо, выкладка',
  tasting: 'Дегустации',
  event: 'Выставки, мероприятия',
  pos: 'POS-материалы, оборудование',
  advertising: 'Реклама (компенсация клиенту)',
  motivation: 'Мотивация сотрудников клиента',
  loyalty: 'Накопительная система для точек',
  promo_price: 'Акционные цены в накладной',
  sampling: 'Семплинг',
  other: 'Прочее',
};

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export async function addExpense(sql: Sql, user: Actor, form: FormData) {
  const cp = String(form.get('counterparty_id') ?? '');
  const title = String(form.get('title') ?? '').trim().slice(0, 200);
  const kind = String(form.get('kind') ?? '');
  const from = String(form.get('period_from') ?? '');
  const to = String(form.get('period_to') ?? '') || from;
  const amount = toDecimal(String(form.get('amount_kzt') ?? ''));
  const status = String(form.get('status') ?? 'plan');
  const comment = String(form.get('comment') ?? '').trim().slice(0, 1000) || null;
  if (!/^[0-9a-f-]{36}$/i.test(cp)) throw new PortalError('Выберите контрагента');
  if (!title) throw new PortalError('Укажите, на что затраты');
  if (!EXPENSE_KINDS[kind]) throw new PortalError('Выберите вид затрат');
  if (!ISO.test(from) || !ISO.test(to) || to < from) throw new PortalError('Период указан с ошибкой');
  if (amount === null || Number(amount) <= 0) throw new PortalError('Сумма должна быть больше нуля');
  if (!['plan', 'fact'].includes(status)) throw new PortalError('Выберите: план или факт');
  const [ok] = await sql`select 1 from counterparties where id = ${cp} and tenant_id = ${user.tenant_id}`;
  if (!ok) throw new PortalError('Контрагент не найден');
  await sql`
    insert into marketing_expenses (tenant_id, counterparty_id, title, kind, period_from, period_to, amount_kzt, status, comment, created_by)
    values (${user.tenant_id}, ${cp}, ${title}, ${kind}, ${from}, ${to}, ${amount}, ${status}, ${comment}, ${user.user_id})`;
}

export async function setExpenseStatus(sql: Sql, user: Actor, id: string, status: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id) || !['plan', 'fact'].includes(status)) throw new PortalError('Запись не найдена');
  const rows = await sql`update marketing_expenses set status = ${status}, updated_at = now()
    where id = ${id} and tenant_id = ${user.tenant_id} and deleted_at is null returning id`;
  if (!rows.length) throw new PortalError('Запись не найдена');
}

export async function removeExpense(sql: Sql, user: Actor, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new PortalError('Запись не найдена');
  const rows = await sql`update marketing_expenses set deleted_at = now()
    where id = ${id} and tenant_id = ${user.tenant_id} and deleted_at is null returning id`;
  if (!rows.length) throw new PortalError('Запись не найдена');
}

// ───────── Расчёт дашборда ─────────

const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const iso = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}-01`;
const nextMonth = (y: number, m: number) => (m === 12 ? iso(y + 1, 1) : iso(y, m + 1));

/**
 * Продажи по контрагенту и месяцу: реализации 1С в тенге с подстановкой загруженной истории.
 * rev — без НДС (для маржи и рентабельности), rev_vat — с НДС (выручка на дашборде).
 */
export async function salesByMonth(sql: Sql, tenantId: string, from: string, to: string, vat: boolean) {
  return sql`
    with lines as (
      select d.counterparty_id as cp, date_trunc('month', d.doc_date)::date as m,
             sl.qty * coalesce(p.weight_net, case when lower(p.unit) in ('кг', 'kg') then 1 end) as kg,
             sl.amount * fx.k / (case when ${vat} and d.currency = 'KZT' then 1 + coalesce(p.vat_rate, 0) / 100 else 1 end) as rev,
             sl.amount * fx.k * (case when not ${vat} and d.currency = 'KZT' then 1 + coalesce(p.vat_rate, 0) / 100 else 1 end) as rev_vat,
             sl.qty * pc.cost as cogs,
             fx.k is null as no_rate
      from documents d
      join shipment_lines sl on sl.document_id = d.id
      join products p on p.id = sl.product_id
      left join lateral (
        select case when d.currency = 'KZT' then 1::numeric else (
          select r.rate / r.multiplier from currency_rates r
          where r.tenant_id = d.tenant_id and r.currency = d.currency and r.rate_date <= d.doc_date
          order by r.rate_date desc limit 1) end as k) fx on true
      left join lateral (
        select c.cost from product_costs c where c.tenant_id = d.tenant_id and c.product_id = p.id
        order by (c.valid_from <= d.doc_date) desc, abs(c.valid_from - d.doc_date) limit 1) pc on true
      where d.tenant_id = ${tenantId} and d.kind = 'shipment' and not d.deleted and d.counterparty_id is not null
        and d.doc_date >= ${from} and d.doc_date < ${to}
    ), ship as (
      select cp, m, sum(kg) as kg, sum(rev) as rev, sum(rev_vat) as rev_vat,
             sum(rev) filter (where cogs is not null) as rev_costed,
             sum(kg) filter (where cogs is not null) as kg_costed,
             sum(cogs) as cogs,
             count(*) filter (where no_rate) as no_rate
      from lines group by cp, m
    ), hist as (
      select counterparty_id as cp, month as m, weight_kg, amount_kzt, amount_vat from sales_history
      where tenant_id = ${tenantId} and month >= ${from} and month < ${to}
    )
    select coalesce(h.cp, s.cp) as cp, coalesce(h.m, s.m)::text as m,
           coalesce(h.weight_kg, s.kg) as kg,
           case when h.cp is not null then coalesce(h.amount_kzt, s.rev) else s.rev end as rev,
           case when h.cp is not null then coalesce(h.amount_vat, h.amount_kzt, s.rev_vat) else s.rev_vat end as rev_vat,
           case when h.cp is null then s.rev_costed end as rev_costed,
           case when h.cp is null then s.kg_costed end as kg_costed,
           case when h.cp is null then s.cogs end as cogs,
           coalesce(s.no_rate, 0) as no_rate,
           h.cp is not null as from_history
    from ship s full join hist h on h.cp = s.cp and h.m = s.m`;
}

/** Маркетинговые затраты за период: сумма делится по дням периода затрат. */
async function marketingFor(sql: Sql, tenantId: string, from: string, toIncl: string) {
  return sql`
    select counterparty_id as cp, status,
           sum(amount_kzt * (least(period_to, ${toIncl}::date) - greatest(period_from, ${from}::date) + 1)::numeric
               / (period_to - period_from + 1)) as amount
    from marketing_expenses
    where tenant_id = ${tenantId} and deleted_at is null and period_from <= ${toIncl}::date and period_to >= ${from}::date
    group by counterparty_id, status`;
}

export type CpRow = {
  id: string; name: string;
  kg: number; base_kg: number; plan_kg: number; plan_pct: number | null; growth_kg: number;
  /** Выручка с НДС (показывается на дашборде); revenue_net — без НДС, для маржи и рентабельности. */
  revenue: number; revenue_net: number; margin_pct: number | null; gross: number | null; cost_coverage: number | null;
  mkt_fact: number; profit: number | null; profitability: number | null; roi_fact: number | null;
  base_year_kg: number; plan_year_kg: number; mkt_year: number; roi_plan: number | null;
  /** Казахстан — договоры в тенге, экспорт — в валюте. */
  segment: 'kz' | 'export';
  /** Маржа на кг и цена за кг без НДС (для оценки прироста от маркетинга). */
  mpk: number | null; price_kg: number | null;
  /** Последний месяц периода: отгрузки и выручка. */
  last_kg: number; last_rev: number;
};

export type ExpenseRow = {
  id: string; cp_id: string; client: string; title: string; kind: string; status: 'plan' | 'fact';
  period_from: string; period_to: string; amount: number;
  /** Потрачено в пределах периода дашборда (сумма делится по дням). */
  spent: number;
  incr_kg: number | null; incr_rev: number | null; incr_margin: number | null; roi: number | null;
};

/**
 * partial — доля последнего месяца периода, которая уже прошла (0..1). Для текущего месяца
 * план и база прошлого года берутся пропорционально прошедшим дням, иначе 11 дней факта
 * сравнивались бы с планом целого месяца.
 */
export async function dashboardData(sql: Sql, tenantId: string, year: number, through: number, partial = 1) {
  const settings = await getSettings(sql, tenantId);
  const k = 1 + settings.plan_growth_pct / 100;
  const sales = await salesByMonth(sql, tenantId, iso(year - 1, 1), iso(year + 1, 1), settings.amounts_include_vat);
  const periodEnd = nextMonth(year, through);
  const lastDay = new Date(Date.UTC(year, through, 0)).toISOString().slice(0, 10);
  const [mktPeriod, mktYear] = await Promise.all([
    marketingFor(sql, tenantId, iso(year, 1), lastDay),
    marketingFor(sql, tenantId, iso(year, 1), `${year}-12-31`),
  ]);
  const [cps, expenses] = await Promise.all([
    sql`select cp.id, cp.name,
               exists (select 1 from contracts c where c.counterparty_id = cp.id and c.currency <> 'KZT')
               and not exists (select 1 from contracts c where c.counterparty_id = cp.id and c.currency = 'KZT') as export
        from counterparties cp where cp.tenant_id = ${tenantId}`,
    sql`select id, counterparty_id as cp, title, kind, status, period_from::text, period_to::text, amount_kzt
        from marketing_expenses
        where tenant_id = ${tenantId} and deleted_at is null and period_from <= ${lastDay}::date and period_to >= ${iso(year, 1)}::date
        order by period_from, title`,
  ]);
  const nameOf = new Map(cps.map((c) => [c.id as string, c.name as string]));
  const exportOf = new Map(cps.map((c) => [c.id as string, Boolean(c.export)]));

  const cur = (m: string) => m >= iso(year, 1) && m < periodEnd;
  const base = (m: string) => m >= iso(year - 1, 1) && m < nextMonth(year - 1, through);
  const baseYear = (m: string) => m < iso(year, 1);

  type Acc = { kg: number; base_kg: number; base_year_kg: number; rev: number; rev_vat: number; rev_costed: number; kg_costed: number; cogs: number; mkt_fact: number; mkt_year: number; last_kg: number; last_rev: number };
  const acc = new Map<string, Acc>();
  const get = (id: string) => {
    let a = acc.get(id);
    if (!a) acc.set(id, (a = { kg: 0, base_kg: 0, base_year_kg: 0, rev: 0, rev_vat: 0, rev_costed: 0, kg_costed: 0, cogs: 0, mkt_fact: 0, mkt_year: 0, last_kg: 0, last_rev: 0 }));
    return a;
  };
  const months = Array.from({ length: 12 }, (_, i) => ({ m: i + 1, fact: 0, base: 0, plan: 0, revenue: 0, hasFact: false, clients: 0 }));
  // Помесячные тонны по контрагенту: [год][месяц] — для прироста от маркетинговых мероприятий.
  const kgBy = new Map<string, { cur: number[]; prev: number[] }>();
  const kgOf = (id: string) => {
    let x = kgBy.get(id);
    if (!x) kgBy.set(id, (x = { cur: Array(12).fill(0), prev: Array(12).fill(0) }));
    return x;
  };
  let noRate = 0;
  let fromHistory = false;
  let histNoAmount = 0;
  let kgWithRev = 0;
  for (const s of sales) {
    const a = get(s.cp);
    const kg = n(s.kg);
    const mi = Number(s.m.slice(5, 7)) - 1;
    if (s.m >= iso(year, 1)) {
      months[mi].fact += kg; months[mi].revenue += n(s.rev_vat); months[mi].hasFact = true;
      if (kg > 0 || n(s.rev) > 0) months[mi].clients += 1;
      kgOf(s.cp).cur[mi] += kg;
      if (mi === through - 1) { a.last_kg += kg; a.last_rev += n(s.rev_vat); }
      if (cur(s.m)) {
        a.kg += kg; a.rev += n(s.rev); a.rev_vat += n(s.rev_vat); a.rev_costed += n(s.rev_costed); a.kg_costed += n(s.kg_costed); a.cogs += n(s.cogs);
        noRate += n(s.no_rate);
        if (s.from_history) fromHistory = true;
        if (s.rev === null) histNoAmount += 1; else kgWithRev += kg;
      }
    } else {
      months[mi].base += kg; months[mi].plan += kg * k;
      kgOf(s.cp).prev[mi] += kg;
      if (baseYear(s.m)) a.base_year_kg += kg;
      if (base(s.m)) a.base_kg += s.m === iso(year - 1, through) ? kg * partial : kg;
    }
  }
  for (const r of mktPeriod) if (r.status === 'fact') get(r.cp).mkt_fact += n(r.amount);
  for (const r of mktYear) get(r.cp).mkt_year += n(r.amount);

  // Маржа компании — запасной вариант для контрагентов без себестоимости по их отгрузкам.
  let tRevC = 0, tKgC = 0, tCogs = 0;
  for (const a of acc.values()) { tRevC += a.rev_costed; tKgC += a.kg_costed; tCogs += a.cogs; }
  const companyMarginPct = tRevC > 0 ? (tRevC - tCogs) / tRevC : null;
  const companyMpk = tKgC > 0 ? (tRevC - tCogs) / tKgC : null;

  const rows: CpRow[] = [];
  for (const [id, a] of acc) {
    if (!a.kg && !a.base_kg && !a.base_year_kg && !a.mkt_year && !a.rev && !a.rev_vat) continue;
    const marginPct = a.rev_costed > 0 ? (a.rev_costed - a.cogs) / a.rev_costed : companyMarginPct;
    const mpk = a.kg_costed > 0 ? (a.rev_costed - a.cogs) / a.kg_costed : companyMpk;
    const gross = marginPct === null ? null : a.rev * marginPct;
    const profit = gross === null ? null : gross - a.mkt_fact;
    const plan = a.base_kg * k;
    const planYear = a.base_year_kg * k;
    const growth = a.kg - a.base_kg;
    rows.push({
      id, name: nameOf.get(id) ?? '—',
      kg: a.kg, base_kg: a.base_kg, plan_kg: plan, plan_pct: plan > 0 ? a.kg / plan : null, growth_kg: growth,
      revenue: a.rev_vat, revenue_net: a.rev, margin_pct: marginPct, gross, cost_coverage: a.rev > 0 ? a.rev_costed / a.rev : null,
      mkt_fact: a.mkt_fact, profit, profitability: profit !== null && a.rev > 0 ? profit / a.rev : null,
      roi_fact: a.mkt_fact > 0 && mpk !== null ? (growth * mpk - a.mkt_fact) / a.mkt_fact : null,
      base_year_kg: a.base_year_kg, plan_year_kg: planYear, mkt_year: a.mkt_year,
      roi_plan: a.mkt_year > 0 && mpk !== null ? ((planYear - a.base_year_kg) * mpk - a.mkt_year) / a.mkt_year : null,
      segment: exportOf.get(id) ? 'export' : 'kz',
      mpk, price_kg: a.kg > 0 && a.rev_vat > 0 ? a.rev_vat / a.kg : null,
      last_kg: a.last_kg, last_rev: a.last_rev,
    });
  }
  rows.sort((x, y) => y.revenue - x.revenue || y.kg - x.kg || y.base_year_kg - x.base_year_kg);

  const sum = (f: (r: CpRow) => number | null) => rows.reduce((s, r) => s + (f(r) ?? 0), 0);
  const tot = {
    kg: sum((r) => r.kg), base_kg: sum((r) => r.base_kg), plan_kg: sum((r) => r.plan_kg),
    revenue: sum((r) => r.revenue), revenue_net: sum((r) => r.revenue_net), gross: sum((r) => r.gross), mkt_fact: sum((r) => r.mkt_fact),
    mkt_year: sum((r) => r.mkt_year), profit: sum((r) => r.profit),
    base_year_kg: sum((r) => r.base_year_kg), plan_year_kg: sum((r) => r.plan_year_kg),
    rev_costed: tRevC, kg_with_rev: kgWithRev,
  };
  const totGrowth = tot.kg - tot.base_kg;
  const totals = {
    ...tot,
    plan_pct: tot.plan_kg > 0 ? tot.kg / tot.plan_kg : null,
    yoy: tot.base_kg > 0 ? tot.kg / tot.base_kg - 1 : null,
    // Итоговая маржа — средневзвешенная по выручке маржа контрагентов (как в строках таблицы).
    margin_pct: tot.revenue_net > 0 && companyMarginPct !== null ? tot.gross / tot.revenue_net : companyMarginPct,
    profitability: tot.revenue_net > 0 && companyMarginPct !== null ? tot.profit / tot.revenue_net : null,
    cost_coverage: tot.revenue_net > 0 ? tRevC / tot.revenue_net : null,
    roi_fact: tot.mkt_fact > 0 && companyMpk !== null ? (totGrowth * companyMpk - tot.mkt_fact) / tot.mkt_fact : null,
    roi_plan: tot.mkt_year > 0 && companyMpk !== null ? ((tot.plan_year_kg - tot.base_year_kg) * companyMpk - tot.mkt_year) / tot.mkt_year : null,
  };

  // Проверки качества данных за период.
  const [quality] = await sql`
    select
      (select count(distinct p.id) from documents d join shipment_lines sl on sl.document_id = d.id join products p on p.id = sl.product_id
        where d.tenant_id = ${tenantId} and d.kind = 'shipment' and not d.deleted and d.doc_date >= ${iso(year, 1)} and d.doc_date < ${periodEnd}
          and p.weight_net is null and lower(p.unit) not in ('кг', 'kg'))::int as no_weight,
      (select count(distinct p.id) from documents d join shipment_lines sl on sl.document_id = d.id join products p on p.id = sl.product_id
        where d.tenant_id = ${tenantId} and d.kind = 'shipment' and not d.deleted and d.doc_date >= ${iso(year, 1)} and d.doc_date < ${periodEnd}
          and not exists (select 1 from product_costs c where c.product_id = p.id))::int as no_cost,
      (select count(*) from sales_history where tenant_id = ${tenantId} and month >= ${iso(year - 1, 1)} and month < ${iso(year, 1)})::int as history_base_rows`;

  const q = quality as unknown as { no_weight: number; no_cost: number; history_base_rows: number };

  // Разрезы: Казахстан (тенговые договоры) и экспорт.
  const segments = (['kz', 'export'] as const).map((seg) => {
    const rs = rows.filter((r) => r.segment === seg);
    const s = (f: (r: CpRow) => number | null) => rs.reduce((x, r) => x + (f(r) ?? 0), 0);
    const plan = s((r) => r.plan_kg), kg = s((r) => r.kg), rev = s((r) => r.revenue), revNet = s((r) => r.revenue_net), gross = s((r) => r.gross);
    return { segment: seg, plan_kg: plan, kg, plan_pct: plan > 0 ? kg / plan : null, revenue: rev,
      share: tot.revenue > 0 ? rev / tot.revenue : null, margin_pct: revNet > 0 && companyMarginPct !== null ? gross / revNet : null };
  });

  // Мероприятия: прирост к тем же дням прошлого года × маржа на кг клиента, против затрат.
  const rowOf = new Map(rows.map((r) => [r.id, r]));
  const yStart = iso(year, 1);
  const expenseRows: ExpenseRow[] = expenses.map((e) => {
    const from = e.period_from > yStart ? e.period_from : yStart;
    const to = e.period_to < lastDay ? e.period_to : lastDay;
    const total = dayDiff(e.period_from, e.period_to) + 1;
    const inside = Math.max(0, dayDiff(from, to) + 1);
    const amount = n(e.amount_kzt);
    const spent = e.status === 'fact' ? (amount * inside) / total : 0;
    const r = rowOf.get(e.cp);
    const series = kgBy.get(e.cp);
    let incrKg: number | null = null;
    if (inside > 0 && series) {
      incrKg = 0;
      for (let mi = 0; mi < through; mi++) {
        const mFrom = iso(year, mi + 1);
        const mTo = new Date(Date.UTC(year, mi + 1, 0)).toISOString().slice(0, 10);
        const ov = dayDiff(from > mFrom ? from : mFrom, to < mTo ? to : mTo) + 1;
        if (ov <= 0) continue;
        const dim = dayDiff(mFrom, mTo) + 1;
        // Текущий месяц идёт не целиком: база прошлого года — пропорционально прошедшим дням.
        const basePart = mi === through - 1 ? partial : 1;
        incrKg += (ov / dim) * (series.cur[mi] - series.prev[mi] * basePart);
      }
    }
    const incrMargin = incrKg !== null && r?.mpk != null ? incrKg * r.mpk : null;
    return {
      id: e.id, cp_id: e.cp, client: nameOf.get(e.cp) ?? '—', title: e.title, kind: e.kind, status: e.status,
      period_from: e.period_from, period_to: e.period_to, amount, spent,
      incr_kg: incrKg, incr_rev: incrKg !== null && r?.price_kg != null ? incrKg * r.price_kg : null, incr_margin: incrMargin,
      roi: e.status === 'fact' && spent > 0 && incrMargin !== null ? (incrMargin - spent) / spent : null,
    };
  });

  return {
    settings, rows, totals, months, segments, expenses: expenseRows,
    /** Sell-in контрагента, кг, за месяцы выбранного года с from по to включительно (1–12). */
    sellinKg: (cp: string, from: number, to: number) => (kgBy.get(cp)?.cur ?? []).slice(from - 1, to).reduce((x, v) => x + v, 0),
    quality: { ...q, no_rate: noRate, from_history: fromHistory, hist_no_amount: histNoAmount },
  };
}

const MONTHS_RU = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
const dayDiff = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

export type SelloutRow = { id: string; name: string; months: string; sellin_kg: number; sellout_kg: number; stock_kg: number | null; weeks: number | null; ratio: number | null };

/**
 * Sell-out из загрузок дистрибьюторов (обработанные, status = done) за период: тонны продаж в точки
 * и остаток на складе дистрибьютора по последней загрузке. Запас в неделях = остаток / средние продажи в неделю.
 */
export async function selloutData(sql: Sql, tenantId: string, from: string, toExcl: string,
  sellinKg: (cp: string, fromMonth: number, toMonth: number) => number): Promise<SelloutRow[]> {
  const rows = await sql`
    with u as (
      select u.* from sellout_uploads u
      where u.tenant_id = ${tenantId} and u.status = 'done' and u.period_from >= ${from}::date and u.period_to < ${toExcl}::date
    ), sold as (
      select u.counterparty_id as cp,
             sum(l.qty * coalesce(p.weight_net, case when lower(p.unit) in ('кг', 'kg') then 1 end)) as kg,
             min(u.period_from) as d1, max(u.period_to) as d2
      from u join sellout_lines l on l.upload_id = u.id left join products p on p.id = l.product_id
      group by 1
    ), last_u as (
      select distinct on (counterparty_id) id, counterparty_id from u order by counterparty_id, period_to desc, created_at desc
    ), stock as (
      select lu.counterparty_id as cp,
             sum(l.stock_qty * coalesce(p.weight_net, case when lower(p.unit) in ('кг', 'kg') then 1 end)) as kg
      from last_u lu join sellout_lines l on l.upload_id = lu.id left join products p on p.id = l.product_id
      where l.stock_qty is not null group by 1
    )
    select s.cp, cp.name, s.kg, (s.d2 - s.d1 + 1) as days, st.kg as stock_kg, s.d1::text as d1, s.d2::text as d2
    from sold s join counterparties cp on cp.id = s.cp left join stock st on st.cp = s.cp
    order by s.kg desc nulls last`;
  return rows.map((r) => {
    const kg = n(r.kg);
    const perWeek = Number(r.days) > 0 ? (kg / Number(r.days)) * 7 : 0;
    const stock = r.stock_kg === null ? null : n(r.stock_kg);
    // Sell-in — за те же месяцы, что покрывают загрузки sell-out.
    const si = sellinKg(r.cp, Number(String(r.d1).slice(5, 7)), Number(String(r.d2).slice(5, 7)));
    const m1 = Number(String(r.d1).slice(5, 7)), m2 = Number(String(r.d2).slice(5, 7));
    return { id: r.cp, name: r.name, months: m1 === m2 ? MONTHS_RU[m1 - 1] : `${MONTHS_RU[m1 - 1]}–${MONTHS_RU[m2 - 1]}`, sellin_kg: si, sellout_kg: kg, stock_kg: stock,
      weeks: stock !== null && perWeek > 0 ? stock / perWeek : null, ratio: si > 0 ? kg / si : null };
  });
}

/** Покрытие АКБ / ОКБ по территориям за месяц (показатели CRM: введённые менеджером или из sell-out). */
export async function coverageData(sql: Sql, tenantId: string, notAfter: string): Promise<{ month: string | null; rows: CoverageRow[] }> {
  if (!(await hasTable(sql, 'territory_stats'))) return { month: null, rows: [] };
  // Последний месяц с показателями, не позже выбранного периода.
  const [m] = await sql`select max(month)::text as m from territory_stats where tenant_id = ${tenantId} and month <= ${notAfter}::date and okb is not null`;
  if (!m?.m) return { month: null, rows: [] };
  const month = String(m.m).slice(0, 10);
  const rows = await salesRows(sql, tenantId, month);
  const by = new Map<string, CoverageRow>();
  for (const r of rows) {
    if (r.okb === null || r.akb === null) continue;
    const key = r.territory?.trim() || r.name;
    const x = by.get(key) ?? { territory: key, okb: 0, akb: 0, clients: [] };
    x.okb += r.okb; x.akb += r.akb; x.clients.push(r.name);
    by.set(key, x);
  }
  return { month, rows: [...by.values()].sort((a, b) => b.akb / (b.okb || 1) - a.akb / (a.okb || 1)) };
}
export type CoverageRow = { territory: string; okb: number; akb: number; clients: string[] };

async function hasTable(sql: Sql, name: string) {
  const [r] = await sql`select to_regclass(${'public.' + name}) is not null as ok`;
  return Boolean(r?.ok);
}

/** Заказы портала, которые сейчас в работе (живые данные). */
export async function pipeline(sql: Sql, tenantId: string) {
  const rows = await sql`
    with o as (
      select o.status, o.payment_status, o.total, o.paid_amount,
             case when o.currency = 'KZT' then 1::numeric else (
               select r.rate / r.multiplier from currency_rates r
               where r.tenant_id = o.tenant_id and r.currency = o.currency order by r.rate_date desc limit 1) end as k,
             (select sum(ol.qty * coalesce(p.weight_net, case when lower(p.unit) in ('кг', 'kg') then 1 end))
                from order_lines ol join products p on p.id = ol.product_id where ol.order_id = o.id) as kg
      from orders o
      where o.tenant_id = ${tenantId}
        and (o.status in ('submitted', 'needs_approval', 'confirmed', 'invoiced') or (o.status = 'shipped' and o.payment_status <> 'paid'))
    )
    select case when status = 'shipped' then 'unpaid' else status end as stage,
           count(*)::int as orders,
           sum(case when status = 'shipped' then (total - paid_amount) * k else total * k end) as amount_kzt,
           sum(kg) as kg,
           count(*) filter (where k is null)::int as no_rate
    from o group by 1`;
  const order = ['submitted', 'needs_approval', 'confirmed', 'invoiced', 'unpaid'];
  return order.map((stage) => {
    const r = rows.find((x) => x.stage === stage);
    return { stage, orders: r ? r.orders : 0, amount_kzt: n(r?.amount_kzt), kg: n(r?.kg), no_rate: r ? r.no_rate : 0 };
  });
}

/** Отгружено с начала текущего месяца (для прогноза месяца). */
export async function monthToDate(sql: Sql, tenantId: string, monthStart: string) {
  const [r] = await sql`
    select coalesce(sum(sl.qty * coalesce(p.weight_net, case when lower(p.unit) in ('кг', 'kg') then 1 end)), 0) as kg
    from documents d join shipment_lines sl on sl.document_id = d.id join products p on p.id = sl.product_id
    where d.tenant_id = ${tenantId} and d.kind = 'shipment' and not d.deleted and d.doc_date >= ${monthStart}`;
  return n(r.kg);
}
