// Индекс здоровья дистрибьютора и ранние сигналы.
// Окно — последние 90 дней по продажам «контрагент × товар × день» (sales_lines). Помесячные строки старых отчётов
// относятся к первому дню месяца. Возвраты отдельно не видны: продажи в sales_lines уже за вычетом возвратов.
// Индекс (0–100) — взвешенная сумма шести составляющих; если данных для составляющей нет, её вес делится между остальными.
import type { Sql } from '../db';
import { plusDays, todayKz, toCents } from '../money';
import { mslLists, mslStatus, missingMigration, type MslStatus } from './msl';
import { isIdleStage } from './crm';

export type HealthPart = { key: string; label: string; weight: number; score: number | null; text: string };
export type HealthSignal = { code: string; tone: 'bad' | 'warn' | 'info'; text: string; action: string };
export type HealthRow = {
  id: string; name: string; channel: string | null; territory: string | null; owner_name: string | null;
  currency: string; stage: string;
  score: number | null; grade: 'good' | 'watch' | 'risk' | 'none';
  parts: HealthPart[]; signals: HealthSignal[];
  kg90: number; kgPrev: number; kgLy: number; dynamics: number | null;
  skus90: number; skusPrev: number; top5: number | null;
  lastBuy: string | null; daysSince: number | null; medianGap: number | null;
  msl: MslStatus | null; stockDays: number | null; stockDate: string | null;
  debt: string | null; overdue: string | null;
  next_action: string | null;
};

export const HEALTH_WEIGHTS = { dynamics: 30, rhythm: 20, msl: 15, breadth: 10, debt: 15, stock: 10 } as const;
export const GRADE_LABEL: Record<HealthRow['grade'], string> = { good: 'Здоров', watch: 'Внимание', risk: 'Риск', none: 'Мало данных' };
export const GRADE_TONE: Record<HealthRow['grade'], string> = { good: 'ok', watch: 'warn', risk: 'bad', none: '' };

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
/** Линейно: при x ≤ lo — 0, при x ≥ hi — 1. */
const lin = (x: number, lo: number, hi: number) => clamp01((x - lo) / (hi - lo));
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
const pct = (x: number) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(Math.round(x * 100))}%`;
const iso = (d: unknown) => (d ? (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10) : null);

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Индекс и сигналы по всем действующим клиентам или по одному. */
export async function healthRows(sql: Sql, tenantId: string, counterpartyId?: string): Promise<HealthRow[]> {
  const today = todayKz();
  const d90 = plusDays(today, -89);
  const d180 = plusDays(today, -179);
  const ly1 = plusDays(today, -454);
  const ly2 = plusDays(today, -365);
  const d365 = plusDays(today, -364);
  const one = counterpartyId ? sql`and cp.id = ${counterpartyId}` : sql``;

  const [clients, sales, tops, buyDays, bought, stock] = await Promise.all([
    sql`
      select cp.id, cp.name, cp.channel, a.territory, ow.full_name as owner_name, a.next_action,
             coalesce(a.stage, 'active') as stage, coalesce(main.currency, 'KZT') as currency, bal.debt, bal.overdue
      from counterparties cp
      left join crm_accounts a on a.counterparty_id = cp.id
      left join profiles ow on ow.user_id = a.owner_user_id
      left join lateral (
        select currency from contracts c where c.counterparty_id = cp.id
        order by c.active desc, c.contract_date desc nulls last limit 1
      ) main on true
      left join lateral (
        select sum(b.debt) as debt, sum(b.overdue) as overdue from balances b join contracts c on c.id = b.contract_id
        where c.counterparty_id = cp.id and b.currency = coalesce(main.currency, 'KZT')
      ) bal on true
      where cp.tenant_id = ${tenantId} and not cp.deleted and cp.client_since is not null and not cp.sales_excluded ${one}
      order by cp.name`,
    sql`
      select l.counterparty_id as cp,
             coalesce(sum(l.weight_kg) filter (where l.day >= ${d90}), 0) as kg90,
             coalesce(sum(l.weight_kg) filter (where l.day >= ${d180} and l.day < ${d90}), 0) as kgprev,
             coalesce(sum(l.weight_kg) filter (where l.day >= ${ly1} and l.day <= ${ly2}), 0) as kgly,
             count(distinct l.product_id) filter (where l.day >= ${d90} and l.qty > 0)::int as skus90,
             count(distinct l.product_id) filter (where l.day >= ${d180} and l.day < ${d90} and l.qty > 0)::int as skusprev
      from sales_lines l join counterparties cp on cp.id = l.counterparty_id
      where l.tenant_id = ${tenantId} and l.day >= ${ly1} ${one}
      group by l.counterparty_id`,
    sql`
      with p as (
        select l.counterparty_id as cp, l.product_id, sum(l.weight_kg) as kg
        from sales_lines l join counterparties cp on cp.id = l.counterparty_id
        where l.tenant_id = ${tenantId} and l.day >= ${d90} ${one}
        group by 1, 2 having sum(l.weight_kg) > 0
      ), r as (select cp, kg, row_number() over (partition by cp order by kg desc) as n, sum(kg) over (partition by cp) as total from p)
      select cp, sum(kg) filter (where n <= 5) / nullif(max(total), 0) as top5 from r group by cp`,
    // Дни закупок за год: продажи по дням и накладные 1С.
    sql`
      select cp, array_agg(distinct d order by d) as days from (
        select l.counterparty_id as cp, l.day as d from sales_lines l join counterparties cp on cp.id = l.counterparty_id
        where l.tenant_id = ${tenantId} and l.by_day and l.qty > 0 and l.day >= ${d365} ${one}
        union
        select d.counterparty_id, d.doc_date from documents d join counterparties cp on cp.id = d.counterparty_id
        where d.tenant_id = ${tenantId} and d.kind = 'shipment' and not d.deleted and d.doc_date >= ${d365} ${one}
      ) x group by cp`,
    sql`
      select distinct l.counterparty_id as cp, l.product_id from sales_lines l join counterparties cp on cp.id = l.counterparty_id
      where l.tenant_id = ${tenantId} and l.day >= ${d90} and l.qty > 0 ${one}`,
    // Последний отчёт об остатках клиента (из «Подобрать заказ») за 60 дней: запас в днях продаж.
    sql`
      select distinct on (r.counterparty_id) r.counterparty_id as cp, r.report_date,
             sum(l.stock_qty) over (partition by r.id) as stock, sum(l.daily_qty) over (partition by r.id) as daily
      from stock_reports r join stock_report_lines l on l.report_id = r.id join counterparties cp on cp.id = r.counterparty_id
      where r.tenant_id = ${tenantId} and r.report_date >= ${plusDays(today, -60)} ${one}
      order by r.counterparty_id, r.report_date desc, r.created_at desc`,
  ]);

  let lists: Awaited<ReturnType<typeof mslLists>> | null = null;
  try {
    lists = await mslLists(sql, tenantId);
  } catch (e) {
    if (!missingMigration(e)) throw e;
  }

  const byCp = <T extends { cp: string }>(rows: readonly T[]) => new Map(rows.map((r) => [r.cp, r]));
  const salesM = byCp(sales as unknown as { cp: string; kg90: string; kgprev: string; kgly: string; skus90: number; skusprev: number }[]);
  const topM = byCp(tops as unknown as { cp: string; top5: string | null }[]);
  const daysM = byCp(buyDays as unknown as { cp: string; days: (string | Date)[] }[]);
  const stockM = byCp(stock as unknown as { cp: string; report_date: string | Date; stock: string; daily: string }[]);
  const boughtM = new Map<string, Set<string>>();
  for (const r of bought) {
    if (!boughtM.has(r.cp)) boughtM.set(r.cp, new Set());
    boughtM.get(r.cp)!.add(r.product_id as string);
  }

  return clients.map((c) => {
    const s = salesM.get(c.id);
    const kg90 = Number(s?.kg90 ?? 0), kgPrev = Number(s?.kgprev ?? 0), kgLy = Number(s?.kgly ?? 0);
    const skus90 = s?.skus90 ?? 0, skusPrev = s?.skusprev ?? 0;
    const top5raw = topM.get(c.id)?.top5;
    const top5 = top5raw === null || top5raw === undefined ? null : Number(top5raw);

    const days = (daysM.get(c.id)?.days ?? []).map((d) => iso(d)!).filter(Boolean);
    const gaps = days.slice(1).map((d, i) => daysBetween(days[i], d)).filter((g) => g > 0);
    const medianGap = gaps.length >= 2 ? median(gaps) : null;
    const lastBuy = days.length ? days[days.length - 1] : null;
    const daysSince = lastBuy ? daysBetween(lastBuy, today) : null;

    const st = stockM.get(c.id);
    const stockDate = st ? iso(st.report_date) : null;
    let stockDays: number | null = null;
    if (st && Number(st.daily) > 0) stockDays = Math.max(0, Math.round(Number(st.stock) / Number(st.daily) - daysBetween(stockDate!, today)));

    const msl = lists && lists.size ? mslStatus(lists, c.channel, boughtM.get(c.id) ?? new Set()) : null;
    const debtC = c.debt ? toCents(String(c.debt)) : null;
    const overC = c.overdue ? toCents(String(c.overdue)) : 0n;

    // Динамика: к тем же 90 дням прошлого года, если продажи тогда были, иначе к предыдущим 90 дням.
    const base = kgLy > 0 ? kgLy : kgPrev > 0 ? kgPrev : 0;
    const dynamics = base > 0 ? kg90 / base - 1 : null;
    const baseLabel = kgLy > 0 ? 'к прошлому году' : 'к предыдущим 90 дням';

    const parts: HealthPart[] = [
      {
        key: 'dynamics', label: 'Динамика объёма', weight: HEALTH_WEIGHTS.dynamics,
        score: dynamics === null ? null : lin(dynamics, -0.4, 0.1),
        text: dynamics === null ? 'нет базы для сравнения' : `${pct(dynamics)} ${baseLabel}`,
      },
      {
        key: 'rhythm', label: 'Ритм закупок', weight: HEALTH_WEIGHTS.rhythm,
        score: medianGap && daysSince !== null ? 1 - lin(daysSince / medianGap, 1, 2) : null,
        text: medianGap && daysSince !== null ? `${daysSince} дн. с закупки, обычно раз в ${Math.round(medianGap)} дн.` : 'мало закупок по дням',
      },
      {
        key: 'msl', label: 'Обязательный ассортимент', weight: HEALTH_WEIGHTS.msl,
        score: msl?.pct ?? null,
        text: msl?.total ? `${msl.have} из ${msl.total} SKU` : 'список не задан',
      },
      {
        key: 'breadth', label: 'Широта ассортимента', weight: HEALTH_WEIGHTS.breadth,
        score: skusPrev > 0 ? lin(skus90 / skusPrev, 0.6, 1) : null,
        text: skusPrev > 0 ? `${skus90} SKU против ${skusPrev}` : `${skus90} SKU`,
      },
      {
        key: 'debt', label: 'Платёжная дисциплина', weight: HEALTH_WEIGHTS.debt,
        score: debtC === null ? null : overC <= 0n ? 1 : debtC > 0n ? 1 - lin(Number(overC) / Number(debtC), 0, 0.5) : 0,
        text: debtC === null ? 'нет сальдо из 1С' : overC > 0n ? 'есть просрочка' : 'без просрочки',
      },
      {
        key: 'stock', label: 'Запас у клиента', weight: HEALTH_WEIGHTS.stock,
        score: stockDays === null ? null : stockDays < 14 ? lin(stockDays, 3, 14) : stockDays <= 45 ? 1 : 1 - 0.7 * lin(stockDays, 45, 90),
        text: stockDays === null ? 'нет свежего отчёта об остатках' : `на ${stockDays} дн. продаж`,
      },
    ];
    const known = parts.filter((p) => p.score !== null);
    const w = known.reduce((a, p) => a + p.weight, 0);
    const score = known.length >= 2 && w > 0 ? Math.round((known.reduce((a, p) => a + p.weight * p.score!, 0) / w) * 100) : null;
    const grade: HealthRow['grade'] = score === null ? 'none' : score >= 70 ? 'good' : score >= 45 ? 'watch' : 'risk';

    const signals: HealthSignal[] = [];
    const paused = isIdleStage(c.stage);
    if (!paused && kg90 === 0 && (kgPrev > 0 || kgLy > 0)) {
      signals.push({ code: 'stopped', tone: 'bad', text: 'Нет закупок 90 дней', action: 'Созвониться с владельцем: что случилось, есть ли остатки, вернуть в график поставок' });
    } else if (!paused && medianGap && daysSince !== null && daysSince > 1.5 * medianGap && daysSince > 14) {
      signals.push({
        code: 'cycle', tone: daysSince > 2 * medianGap ? 'bad' : 'warn',
        text: `Пропустил цикл: ${daysSince} дн. без закупки при обычных ${Math.round(medianGap)}`,
        action: 'Позвонить, уточнить остатки и предложить заказ по «Подобрать заказ»',
      });
    }
    if (dynamics !== null && dynamics <= -0.2 && kg90 > 0) {
      signals.push({
        code: 'drop', tone: dynamics <= -0.4 ? 'bad' : 'warn', text: `Объём ${pct(dynamics)} ${baseLabel}`,
        action: 'Разобрать причины (цена, конкурент, сток, сезон) и договориться о плане восстановления',
      });
    }
    if (skusPrev >= 4 && skus90 < 0.75 * skusPrev) {
      signals.push({ code: 'narrow', tone: 'warn', text: `Ассортимент сузился: ${skus90} SKU против ${skusPrev}`, action: 'Вернуть выпавшие позиции, предложить пробную поставку' });
    }
    if (overC > 0n && dynamics !== null && dynamics < -0.1) {
      signals.push({ code: 'debt', tone: 'bad', text: 'Просрочка оплаты при падающих закупках', action: 'Согласовать график погашения до следующей отгрузки' });
    }
    if (kg90 > 0 && msl?.total && msl.pct !== null && msl.pct < 0.6) {
      signals.push({ code: 'msl', tone: 'warn', text: `Обязательный ассортимент: ${msl.have} из ${msl.total}`, action: 'Предложить недостающие SKU из обязательного списка' });
    }
    if (stockDays !== null && stockDays < 7) {
      signals.push({ code: 'oos', tone: 'bad', text: `Запас на ${stockDays} дн. — риск пустой полки`, action: 'Предложить заказ сейчас, чтобы не потерять полку' });
    } else if (stockDays !== null && stockDays > 60) {
      signals.push({ code: 'overstock', tone: 'warn', text: `Затоваривание: запас на ${stockDays} дн.`, action: 'Помочь распродать: промо в точках, перераспределение, пауза в отгрузках' });
    }
    if (top5 !== null && top5 > 0.85 && skus90 >= 6) {
      signals.push({ code: 'concentration', tone: 'info', text: `${Math.round(top5 * 100)}% объёма — 5 SKU`, action: 'Расширить матрицу, предложить новинки' });
    }

    return {
      id: c.id, name: c.name, channel: c.channel, territory: c.territory, owner_name: c.owner_name,
      currency: c.currency, stage: c.stage, score, grade, parts, signals,
      kg90, kgPrev, kgLy, dynamics, skus90, skusPrev, top5, lastBuy, daysSince, medianGap,
      msl, stockDays, stockDate, debt: c.debt, overdue: c.overdue, next_action: c.next_action,
    };
  });
}

const TONE_RANK = { bad: 0, warn: 1, info: 2 } as const;
/** Сигналы по всем клиентам, самые срочные первыми. */
export function flatSignals(rows: HealthRow[]) {
  return rows
    .flatMap((r) => r.signals.map((s) => ({ ...s, row: r })))
    .sort((a, b) => TONE_RANK[a.tone] - TONE_RANK[b.tone] || (a.row.score ?? 101) - (b.row.score ?? 101));
}
