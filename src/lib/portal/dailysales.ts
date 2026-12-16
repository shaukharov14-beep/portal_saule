// Продажи по дням (sell-in day to day) в sales_lines.
//
// Источники:
// • обмен с 1С — реализации (З-2) с позициями: при каждой принятой или изменённой реализации портал пересчитывает
//   строки «контрагент × товар × день» этого дня (source = 'exchange');
// • ручной шлюз — «Отчёт о реализации товаров» 1С файлом (source = 'report', см. salesreport.ts). Дни, за которые
//   загружен отчёт, записываются в sales_report_days, и обмен их больше не трогает: отчёт точнее (в нём возвраты).
//   Вернуть такие дни обмену — rebuildFromExchange(..., { dropReports: true }).
//
// Вес — вес нетто из 1С (товар на кг — 1). У товара без веса тонны не считаются (0), а сумма учитывается:
// такие товары показаны на странице «Данные и план», вес заполняется в «Товары → Упаковка». Сумма — с НДС,
// в тенге (валюта — по курсу 1С на дату реализации); без НДС: валюта — 0%, тенге — ставка товара,
// иначе 12% до 2026 года и 16% с 2026-го. Возвраты обмен не передаёт — их видно только в отчёте.
import type { Sql, Tx } from '../db';

type Q = Sql | Tx;
export type CpDay = { cp: string; day: string };

const monthOf = (d: string) => `${d.slice(0, 7)}-01`;

/** Пересчитать строки обмена за пары «контрагент × день». Дни, закрытые отчётом, не трогаются. */
export async function rebuildExchangeSales(sql: Q, tenantId: string, keys: CpDay[]) {
  const uniq = [...new Map(keys.filter((k) => k.cp && k.day).map((k) => [`${k.cp}|${k.day}`, k])).values()];
  if (!uniq.length) return;
  const cps = uniq.map((k) => k.cp), days = uniq.map((k) => k.day);
  await sql`
    delete from sales_lines l
    using unnest(${cps}::uuid[], ${days}::date[]) as k(cp, day)
    where l.tenant_id = ${tenantId} and l.source = 'exchange' and l.counterparty_id = k.cp and l.day = k.day`;
  await sql`
    insert into sales_lines (tenant_id, counterparty_id, product_id, month, day, by_day, source, qty, weight_kg, amount, amount_net)
    select d.tenant_id, d.counterparty_id, sl.product_id, date_trunc('month', d.doc_date)::date, d.doc_date, true, 'exchange',
           sum(sl.qty), round(sum(sl.qty * coalesce(w.kg, 0)), 3),
           round(sum(sl.amount * coalesce(fx.k, 0) * case when not st.inc and d.currency = 'KZT' then 1 + v.rate / 100 else 1 end), 2),
           round(sum(sl.amount * coalesce(fx.k, 0) / case when st.inc and d.currency = 'KZT' then 1 + v.rate / 100 else 1 end), 2)
    from unnest(${cps}::uuid[], ${days}::date[]) as k(cp, day)
    join documents d on d.tenant_id = ${tenantId} and d.kind = 'shipment' and not d.deleted
                    and d.counterparty_id = k.cp and d.doc_date = k.day
    join counterparties c on c.id = d.counterparty_id and not c.sales_excluded
    join shipment_lines sl on sl.document_id = d.id
    join products p on p.id = sl.product_id
    cross join lateral (select coalesce(p.weight_net, case when lower(p.unit) in ('кг', 'kg') then 1 end) as kg) w
    cross join lateral (select case when d.currency = 'KZT'
      then coalesce(p.vat_rate, case when d.doc_date < '2026-01-01' then 12 else 16 end) else 0 end as rate) v
    cross join lateral (select coalesce((select amounts_include_vat from analytics_settings a where a.tenant_id = d.tenant_id), true) as inc) st
    left join lateral (
      select case when d.currency = 'KZT' then 1::numeric else (
        select r.rate / r.multiplier from currency_rates r
        where r.tenant_id = d.tenant_id and r.currency = d.currency
        order by (r.rate_date <= d.doc_date) desc, abs(r.rate_date - d.doc_date) limit 1) end as k) fx on true
    where not exists (select 1 from sales_report_days r where r.tenant_id = d.tenant_id and r.day = d.doc_date)
    group by d.tenant_id, d.counterparty_id, sl.product_id, d.doc_date`;
  await rebuildHistory(sql, tenantId, null, [...new Set(days.map(monthOf))], 'mixed');
}

/**
 * Итоги «контрагент × месяц» для дашборда (sales_history) из строк по ассортименту.
 * Месяцы, где есть данные отчёта, пересобираются целиком (отчёт + дни обмена). Месяцы только с обменом
 * дашборд считает сам по реализациям — там sales_history не нужна; mode 'report' (после удаления отчёта)
 * её удаляет, 'mixed' (после пересчёта обмена) не трогает: там может быть история из таблицы итогов.
 */
export async function rebuildHistory(sql: Q, tenantId: string, userId: string | null, months: string[], mode: 'report' | 'mixed') {
  if (!months.length) return;
  const withReport = (await sql`
    select distinct month::text as m from sales_lines
    where tenant_id = ${tenantId} and source = 'report' and month = any(${months}::date[])`).map((r) => r.m as string);
  const drop = mode === 'report' ? months : withReport;
  if (!drop.length) return;
  await sql`delete from sales_history where tenant_id = ${tenantId} and month = any(${drop}::date[])`;
  if (!withReport.length) return;
  await sql`
    insert into sales_history (tenant_id, counterparty_id, month, weight_kg, amount_kzt, amount_vat, uploaded_by)
    select tenant_id, counterparty_id, month, greatest(sum(weight_kg), 0), sum(amount_net), sum(amount), ${userId}
    from sales_lines where tenant_id = ${tenantId} and month = any(${withReport}::date[])
    group by tenant_id, counterparty_id, month`;
}

/** Пары «контрагент × день» с реализациями за период [from, to]. */
async function shipmentDays(sql: Q, tenantId: string, from: string, to: string): Promise<CpDay[]> {
  const rows = await sql`
    select distinct counterparty_id as cp, doc_date::text as day from documents
    where tenant_id = ${tenantId} and kind = 'shipment' and counterparty_id is not null
      and doc_date >= ${from} and doc_date <= ${to}`;
  return rows.map((r) => ({ cp: r.cp as string, day: r.day as string }));
}

/**
 * Пересобрать продажи за период из реализаций обмена. dropReports — снять загруженные отчёты за эти дни
 * (вернуть дни обмену); иначе дни отчёта остаются как есть.
 */
export async function rebuildFromExchange(sql: Sql, tenantId: string, from: string, to: string, dropReports: boolean) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) throw new Error('bad range');
  return sql.begin(async (tx) => {
    const months = (await tx`
      select to_char(m, 'YYYY-MM-DD') as m from generate_series(date_trunc('month', ${from}::date), ${to}::date, interval '1 month') m`)
      .map((r) => r.m as string);
    let dropped = 0;
    if (dropReports) {
      // Помесячная строка отчёта удаляется, только если период закрывает месяц целиком.
      await tx`
        delete from sales_lines where tenant_id = ${tenantId} and source = 'report'
          and ((by_day and day >= ${from} and day <= ${to})
            or (not by_day and month >= ${from} and (month + interval '1 month' - interval '1 day')::date <= ${to}))`;
      const r = await tx`
        delete from sales_report_days d where tenant_id = ${tenantId} and day >= ${from} and day <= ${to}
          and not exists (select 1 from sales_lines l where l.tenant_id = d.tenant_id and l.source = 'report'
                          and not l.by_day and l.month = date_trunc('month', d.day)::date)`;
      dropped = r.count;
    }
    await tx`delete from sales_lines where tenant_id = ${tenantId} and source = 'exchange' and day >= ${from} and day <= ${to}`;
    const keys = await shipmentDays(tx, tenantId, from, to);
    for (let i = 0; i < keys.length; i += 2000) await rebuildExchangeSales(tx, tenantId, keys.slice(i, i + 2000));
    await rebuildHistory(tx, tenantId, null, months, dropReports ? 'report' : 'mixed');
    return { days: new Set(keys.map((k) => k.day)).size, dropped };
  });
}

export type DayRow = {
  day: string; kg: number; amount: number; clients: number;
  /** Реализаций, пришедших по обмену за этот день. */
  docs: number;
  source: 'exchange' | 'report' | 'month' | 'none';
};

/** Sell-in по дням за период — для контроля: откуда данные дня и сколько реализаций пришло по обмену. */
export async function dailySellIn(sql: Sql, tenantId: string, from: string, to: string): Promise<DayRow[]> {
  const rows = await sql`
    with days as (select d::date as day from generate_series(${from}::date, ${to}::date, interval '1 day') d),
    l as (
      select day, sum(weight_kg) as kg, sum(amount) as amount, count(distinct counterparty_id)::int as clients
      from sales_lines where tenant_id = ${tenantId} and by_day and day >= ${from} and day <= ${to} group by day),
    m as (select distinct month from sales_lines where tenant_id = ${tenantId} and not by_day),
    docs as (
      select doc_date as day, count(*)::int as n from documents
      where tenant_id = ${tenantId} and kind = 'shipment' and not deleted and doc_date >= ${from} and doc_date <= ${to}
      group by doc_date)
    select days.day::text as day, coalesce(l.kg, 0) as kg, coalesce(l.amount, 0) as amount, coalesce(l.clients, 0) as clients,
           coalesce(docs.n, 0) as docs,
           case when exists (select 1 from m where m.month = date_trunc('month', days.day)::date) then 'month'
                when exists (select 1 from sales_report_days r where r.tenant_id = ${tenantId} and r.day = days.day) then 'report'
                when l.day is not null or docs.n is not null then 'exchange' else 'none' end as source
    from days left join l on l.day = days.day left join docs on docs.day = days.day
    order by days.day desc`;
  return rows.map((r) => ({
    day: r.day, kg: Number(r.kg), amount: Number(r.amount), clients: r.clients, docs: r.docs, source: r.source,
  }));
}

/** Товары без веса в продажах по обмену за период: тонны по ним не считаются. */
export async function productsWithoutWeight(sql: Sql, tenantId: string, from: string) {
  return sql`
    select p.id, p.name, sum(l.amount) as amount, max(l.day)::text as last
    from sales_lines l join products p on p.id = l.product_id
    where l.tenant_id = ${tenantId} and l.source = 'exchange' and l.day >= ${from}
      and p.weight_net is null and lower(p.unit) not in ('кг', 'kg')
    group by p.id, p.name order by amount desc limit 20`;
}
