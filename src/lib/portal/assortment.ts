// Отчёт по ассортименту: что продаём и кому — по истории продаж «контрагент × товар × месяц» (sales_lines).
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

/** Границы данных: первый и последний загруженный месяц. */
export async function dataSpan(sql: Sql, tenantId: string) {
  const [r] = await sql`select min(month)::text as m1, max(month)::text as m2 from sales_lines where tenant_id = ${tenantId}`;
  return r?.m1 ? { first: r.m1 as string, last: r.m2 as string } : null;
}

/**
 * Пары «контрагент × товар» за период [from, to] (месяцы включительно) и за те же месяцы годом раньше.
 */
export async function loadAssortment(sql: Sql, tenantId: string, from: string, to: string) {
  const pf = shiftMonth(from, -12), pt = shiftMonth(to, -12);
  const [pairs, cps, prods] = await Promise.all([
    sql`
      select counterparty_id as cp, product_id as product,
             coalesce(sum(weight_kg) filter (where month >= ${iso(from)} and month <= ${iso(to)}), 0) as kg,
             coalesce(sum(amount) filter (where month >= ${iso(from)} and month <= ${iso(to)}), 0) as amount,
             coalesce(sum(qty) filter (where month >= ${iso(from)} and month <= ${iso(to)}), 0) as qty,
             coalesce(sum(weight_kg) filter (where month >= ${pf} and month <= ${pt}), 0) as pkg,
             coalesce(sum(amount) filter (where month >= ${pf} and month <= ${pt}), 0) as pamount
      from sales_lines
      where tenant_id = ${tenantId} and ((month >= ${iso(from)} and month <= ${iso(to)}) or (month >= ${pf} and month <= ${pt}))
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

/** Помесячно: вес и сумма по месяцам периода (для карточки товара или клиента). */
export async function monthly(sql: Sql, tenantId: string, from: string, to: string, by: { cp?: string; product?: string; cps?: string[] }) {
  return sql`
    select month::text as m, sum(weight_kg) as kg, sum(amount) as amount
    from sales_lines
    where tenant_id = ${tenantId} and month >= ${iso(from)} and month <= ${iso(to)}
      ${by.cp ? sql`and counterparty_id = ${by.cp}` : sql``}
      ${by.product ? sql`and product_id = ${by.product}` : sql``}
      ${by.cps ? sql`and counterparty_id = any(${by.cps}::uuid[])` : sql``}
    group by month order by month`;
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

/** Помесячно по парам «контрагент × товар» за период (для промежуточных итогов в таблице товаров). */
export async function pairMonths(sql: Sql, tenantId: string, from: string, to: string) {
  const rows = await sql`
    select counterparty_id as cp, product_id as product, to_char(month, 'YYYY-MM') as m,
           sum(weight_kg) as kg, sum(amount) as amount
    from sales_lines
    where tenant_id = ${tenantId} and month >= ${iso(from)} and month <= ${iso(to)}
    group by counterparty_id, product_id, month`;
  return rows.map((r) => ({ cp: r.cp as string, product: r.product as string, m: r.m as string, kg: Number(r.kg), amount: Number(r.amount) }));
}
