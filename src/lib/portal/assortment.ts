// Отчёт по ассортименту: что продаём и кому — по продажам «контрагент × товар × день» (sales_lines; старые отчёты — по месяцу).
// Только объёмы и выручка с НДС; маржа и себестоимость здесь не участвуют.
import type { Sql } from '../db';

export type Metric = 'kg' | 'amount';
export type Dim = 'channel' | 'region';

export type Pair = { cp: string; product: string; kg: number; amount: number; qty: number; pkg: number; pamount: number };
export type CpInfo = { id: string; name: string; channel: string; region: string };
export type ProductInfo = { id: string; name: string; category: string; weight: number | null; unit: string };

export const NO_CHANNEL = 'Без группы';
export const NO_REGION = 'Регион не указан';

const iso = (m: string) => `${m.slice(0, 7)}-01`;
export function shiftMonth(m: string, delta: number) {
  const y = Number(m.slice(0, 4)), mm = Number(m.slice(5, 7)) - 1 + delta;
  const d = new Date(Date.UTC(y, mm, 1));
  return d.toISOString().slice(0, 10);
}
/** Последний день месяца. */
export const monthEnd = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);

/**
 * Строки sales_lines за дни [from, to] включительно: строки по дням — по дате, помесячные (старые отчёты) —
 * только если месяц целиком внутри периода.
 */
function inRange(sql: Sql, from: string, to: string) {
  return sql`((by_day and day >= ${from}::date and day <= ${to}::date)
    or (not by_day and month >= ${from}::date and (month + interval '1 month' - interval '1 day')::date <= ${to}::date))`;
}

/** Границы данных: первый и последний месяц и последний день с продажами по дням. */
export async function dataSpan(sql: Sql, tenantId: string) {
  const [r] = await sql`
    select min(month)::text as m1, max(month)::text as m2, min(day) filter (where by_day)::text as d1, max(day) filter (where by_day)::text as d2
    from sales_lines where tenant_id = ${tenantId}`;
  return r?.m1 ? { first: r.m1 as string, last: r.m2 as string, firstDay: (r.d1 as string | null) ?? r.m1, lastDay: (r.d2 as string | null) ?? monthEnd(r.m2) } : null;
}

/** Месяцы, загруженные только помесячно, которые период режет частично: их продажи в период не попадают. */
export async function partialMonths(sql: Sql, tenantId: string, from: string, to: string) {
  const rows = await sql`
    select distinct month::text as m from sales_lines
    where tenant_id = ${tenantId} and not by_day and month <= ${to}::date and (month + interval '1 month' - interval '1 day')::date >= ${from}::date
      and not (month >= ${from}::date and (month + interval '1 month' - interval '1 day')::date <= ${to}::date)
    order by 1`;
  return rows.map((r) => r.m as string);
}

/**
 * Пары «контрагент × товар» за дни [from, to] и, если задан prev, за другой период (сравнение).
 */
export async function loadAssortment(sql: Sql, tenantId: string, from: string, to: string, prev?: { from: string; to: string }) {
  const cur = inRange(sql, from, to);
  const old = prev ? inRange(sql, prev.from, prev.to) : sql`false`;
  const [pairs, cps, prods] = await Promise.all([
    sql`
      select counterparty_id as cp, product_id as product,
             coalesce(sum(weight_kg) filter (where ${cur}), 0) as kg,
             coalesce(sum(amount) filter (where ${cur}), 0) as amount,
             coalesce(sum(qty) filter (where ${cur}), 0) as qty,
             coalesce(sum(weight_kg) filter (where ${old}), 0) as pkg,
             coalesce(sum(amount) filter (where ${old}), 0) as pamount
      from sales_lines
      where tenant_id = ${tenantId} and (${cur} or ${old})
      group by counterparty_id, product_id`,
    sql`
      select c.id, c.name, c.channel, p.region from counterparties c
      left join counterparty_profiles p on p.counterparty_id = c.id
      where c.tenant_id = ${tenantId} and exists (select 1 from sales_lines l where l.counterparty_id = c.id)`,
    sql`
      select p.id, p.name, p.group_name, p.weight_net, p.unit from products p
      where p.tenant_id = ${tenantId} and exists (select 1 from sales_lines l where l.product_id = p.id)`,
  ]);
  const cpMap = new Map<string, CpInfo>(cps.map((c) => [c.id as string, {
    id: c.id, name: c.name, channel: (c.channel as string | null)?.trim() || NO_CHANNEL, region: (c.region as string | null)?.trim() || NO_REGION,
  }]));
  const prodMap = new Map<string, ProductInfo>(prods.map((p) => [p.id as string, {
    id: p.id, name: p.name, category: p.group_name ?? 'Прочее', weight: p.weight_net === null ? null : Number(p.weight_net), unit: p.unit,
  }]));
  const list: Pair[] = pairs.map((r) => ({
    cp: r.cp, product: r.product, kg: Number(r.kg), amount: Number(r.amount), qty: Number(r.qty), pkg: Number(r.pkg), pamount: Number(r.pamount),
  }));
  return { pairs: list, cps: cpMap, products: prodMap };
}

/**
 * Ряд по периодам для карточки товара или клиента: по месяцам или по дням (by = 'day').
 * В ряду по дням помесячная строка старого отчёта стоит на 1-м числе с пометкой month = true.
 */
export async function series(
  sql: Sql, tenantId: string, from: string, to: string,
  by: { cp?: string; product?: string; cps?: string[]; step?: 'month' | 'day' },
) {
  const key = by.step === 'day' ? sql`day` : sql`month`;
  const rows = await sql`
    select ${key}::text as m, bool_or(not by_day) as month_only, sum(weight_kg) as kg, sum(amount) as amount
    from sales_lines
    where tenant_id = ${tenantId} and ${inRange(sql, from, to)}
      ${by.cp ? sql`and counterparty_id = ${by.cp}` : sql``}
      ${by.product ? sql`and product_id = ${by.product}` : sql``}
      ${by.cps ? sql`and counterparty_id = any(${by.cps}::uuid[])` : sql``}
    group by 1 order by 1`;
  return rows.map((r) => ({ m: r.m as string, monthOnly: Boolean(r.month_only) && by.step === 'day', kg: Number(r.kg), amount: Number(r.amount) }));
}

export type Agg = { key: string; kg: number; amount: number; pkg: number; pamount: number; qty: number; n: number };

/** Сложить пары по ключу; n — сколько различных «других» сущностей (клиентов у товара, SKU у клиента) с покупкой. */
export function aggregate(pairs: Pair[], keyOf: (p: Pair) => string, otherOf: (p: Pair) => string): Agg[] {
  const m = new Map<string, Agg & { others: Set<string> }>();
  for (const p of pairs) {
    const k = keyOf(p);
    let a = m.get(k);
    if (!a) m.set(k, (a = { key: k, kg: 0, amount: 0, pkg: 0, pamount: 0, qty: 0, n: 0, others: new Set() }));
    a.kg += p.kg; a.amount += p.amount; a.pkg += p.pkg; a.pamount += p.pamount; a.qty += p.qty;
    if (p.kg > 0 || p.amount > 0) a.others.add(otherOf(p));
  }
  return [...m.values()].map(({ others, ...a }) => ({ ...a, n: others.size }));
}

export const val = (a: { kg: number; amount: number }, m: Metric) => (m === 'kg' ? a.kg : a.amount);
export const prevVal = (a: { pkg: number; pamount: number }, m: Metric) => (m === 'kg' ? a.pkg : a.pamount);
export const growth = (a: { kg: number; amount: number; pkg: number; pamount: number }, m: Metric) => {
  const p = prevVal(a, m);
  return p > 0 ? val(a, m) / p - 1 : null;
};

/** Помесячно по парам «контрагент × товар» за месяцы from–to (для промежуточных итогов в таблице товаров). */
export async function pairMonths(sql: Sql, tenantId: string, from: string, to: string) {
  const rows = await sql`
    select counterparty_id as cp, product_id as product, to_char(month, 'YYYY-MM') as m,
           sum(weight_kg) as kg, sum(amount) as amount
    from sales_lines
    where tenant_id = ${tenantId} and month >= ${iso(from)} and month <= ${iso(to)}
    group by counterparty_id, product_id, month`;
  return rows.map((r) => ({ cp: r.cp as string, product: r.product as string, m: r.m as string, kg: Number(r.kg), amount: Number(r.amount) }));
}
