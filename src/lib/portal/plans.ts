// План и KPI дистрибьютора (CRM): на месяц — sell-in (кг), АКБ (точек) и sell-out (деньги в валюте договора).
// Sell-in без введённого плана — по правилу дашборда: тот же месяц прошлого года × (1 + % роста из настроек).
// Факт sell-in — как на дашборде (история продаж важнее отгрузок 1С за тот же месяц), АКБ и sell-out — как в воронке.
import type { Sql } from '../db';
import { toCents, todayKz } from '../money';
import { getSettings, salesByMonth } from './analytics';
import { addMonths, salesRows, type Stage } from './crm';
import { PortalError } from './orders';

type Actor = { user_id: string; tenant_id: string };

export type PlanRow = {
  id: string; name: string; territory: string | null; owner_name: string | null; stage: Stage; currency: string;
  sellin_plan: number | null;      // введённый план, кг
  sellin_auto: number | null;      // по правилу «прошлый год + %», кг
  sellin_fact: number;             // кг
  akb_plan: number | null; akb_fact: number | null;
  sellout_plan: string | null; sellout_fact: string | null;
};

export const sellinPlanOf = (r: PlanRow) => r.sellin_plan ?? r.sellin_auto;

/** Выполнение плана (доля), null — плана нет. */
export function ratio(fact: number | bigint | null, plan: number | bigint | null): number | null {
  if (plan === null || fact === null || Number(plan) <= 0) return null;
  return Number(fact) / Number(plan);
}

/** Сводный KPI дистрибьютора — среднее выполнение по показателям, где есть план (каждый не больше 150%). */
export function kpiOf(r: PlanRow): number | null {
  const parts = [
    ratio(r.sellin_fact, sellinPlanOf(r)),
    ratio(r.akb_fact, r.akb_plan),
    r.sellout_plan === null ? null : ratio(r.sellout_fact === null ? 0n : toCents(r.sellout_fact), toCents(r.sellout_plan)),
  ].filter((x): x is number => x !== null);
  return parts.length ? parts.reduce((s, x) => s + Math.min(x, 1.5), 0) / parts.length : null;
}

/** Доля прошедшего месяца: для текущего — по дням, для прошлых — 1, для будущих — 0. */
export function monthElapsed(month: string): number {
  const today = todayKz();
  const next = addMonths(month, 1);
  if (today >= next) return 1;
  if (today < month) return 0;
  const total = (Date.parse(next) - Date.parse(month)) / 86_400_000;
  return (Date.parse(today) - Date.parse(month)) / 86_400_000 / total + 1 / total;
}

export async function planRows(sql: Sql, tenantId: string, month: string, counterpartyId?: string): Promise<{ rows: PlanRow[]; growthPct: number }> {
  const settings = await getSettings(sql, tenantId);
  const k = 1 + settings.plan_growth_pct / 100;
  const lastYear = addMonths(month, -12);
  const [funnel, cur, prev, plans] = await Promise.all([
    salesRows(sql, tenantId, month, counterpartyId),
    salesByMonth(sql, tenantId, month, addMonths(month, 1), settings.amounts_include_vat),
    salesByMonth(sql, tenantId, lastYear, addMonths(lastYear, 1), settings.amounts_include_vat),
    sql`select counterparty_id, sellin_kg, akb, sellout_amount from crm_plans where tenant_id = ${tenantId} and month = ${month}`,
  ]);
  const kg = (rows: typeof cur) => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(r.cp, (m.get(r.cp) ?? 0) + Number(r.kg ?? 0));
    return m;
  };
  const factKg = kg(cur);
  const baseKg = kg(prev);
  const planBy = new Map(plans.map((p) => [p.counterparty_id as string, p]));
  const rows = funnel.filter((r) => r.is_client).map((r): PlanRow => {
    const p = planBy.get(r.id);
    const base = baseKg.get(r.id);
    return {
      id: r.id, name: r.name, territory: r.territory, owner_name: r.owner_name, stage: r.stage, currency: r.currency,
      sellin_plan: p?.sellin_kg != null ? Number(p.sellin_kg) : null,
      sellin_auto: base ? Math.round(base * k) : null,
      sellin_fact: factKg.get(r.id) ?? 0,
      akb_plan: p?.akb ?? null, akb_fact: r.akb,
      sellout_plan: p?.sellout_amount ?? null, sellout_fact: r.sellout,
    };
  });
  return { rows, growthPct: settings.plan_growth_pct };
}

function num(form: FormData, key: string, label: string, max: number, digits: number): number | null {
  const raw = String(form.get(key) ?? '').replace(/\s/g, '').replace(',', '.');
  if (!raw) return null;
  if (!/^\d+(\.\d+)?$/.test(raw)) throw new PortalError(`${label}: введите число`);
  const v = Number(raw);
  if (v > max) throw new PortalError(`${label}: слишком большое число`);
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

/** Сохранить планы месяца по всем строкам формы. Пустые поля — плана нет (sell-in тогда по правилу). */
export async function savePlans(sql: Sql, user: Actor, form: FormData): Promise<number> {
  const month = String(form.get('month') ?? '');
  if (!/^\d{4}-\d{2}-01$/.test(month)) throw new PortalError('Выберите месяц');
  const ids = form.getAll('id').map(String).filter((x) => /^[0-9a-f-]{36}$/i.test(x));
  const known = new Map((await sql`
    select cp.id, coalesce((select currency from contracts c where c.counterparty_id = cp.id
                            order by c.active desc, c.contract_date desc nulls last limit 1), 'KZT') as currency
    from counterparties cp where cp.tenant_id = ${user.tenant_id} and not cp.deleted and cp.id = any(${ids}::uuid[])`)
    .map((r) => [r.id as string, r.currency as string]));
  let saved = 0;
  await sql.begin(async (tx) => {
    for (const id of ids) {
      const currency = known.get(id);
      if (!currency) continue;
      const t = num(form, `si_${id}`, 'Sell-in, т', 100_000, 3);
      const akb = num(form, `akb_${id}`, 'АКБ', 1_000_000, 0);
      const so = num(form, `so_${id}`, 'Sell-out', 1e12, 2);
      if (t === null && akb === null && so === null) {
        await tx`delete from crm_plans where counterparty_id = ${id} and month = ${month} and tenant_id = ${user.tenant_id}`;
        continue;
      }
      await tx`
        insert into crm_plans (counterparty_id, month, tenant_id, sellin_kg, akb, sellout_amount, currency, updated_by)
        values (${id}, ${month}, ${user.tenant_id}, ${t === null ? null : String(Math.round(t * 1000 * 1000) / 1000)},
                ${akb}, ${so === null ? null : so.toFixed(2)}, ${currency}, ${user.user_id})
        on conflict (counterparty_id, month) do update set
          sellin_kg = excluded.sellin_kg, akb = excluded.akb, sellout_amount = excluded.sellout_amount,
          currency = excluded.currency, updated_at = now(), updated_by = excluded.updated_by`;
      saved += 1;
    }
  });
  return saved;
}

/** Скопировать планы прошлого месяца туда, где на этот месяц плана ещё нет. */
export async function copyPlans(sql: Sql, user: Actor, month: string): Promise<number> {
  const rows = await sql`
    insert into crm_plans (counterparty_id, month, tenant_id, sellin_kg, akb, sellout_amount, currency, updated_by)
    select counterparty_id, ${month}::date, tenant_id, sellin_kg, akb, sellout_amount, currency, ${user.user_id}
    from crm_plans where tenant_id = ${user.tenant_id} and month = ${addMonths(month, -1)}
    on conflict (counterparty_id, month) do nothing
    returning counterparty_id`;
  return rows.length;
}
