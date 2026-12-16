// Совместный бизнес-план (JBP) для кабинета партнёра: план закупки на месяц и квартал, обязательства по соглашениям
// («сколько осталось до бонуса»), обязательный ассортимент, маркетинговый бюджет и запас — всё, что фабрика видит о партнёре,
// партнёр видит о себе.
import type { Sql } from '../db';
import { todayKz } from '../money';
import { budgetRows } from './budget';
import { addMonths, currentMonth } from './crm';
import { quarterStart } from './goals';
import { healthRows } from './health';
import { commitmentProgress, KINDS } from './marketing';
import { monthElapsed, planRows, sellinPlanOf } from './plans';

export async function partnerPlan(sql: Sql, tenantId: string, counterpartyId: string) {
  const today = todayKz();
  const month = currentMonth();
  const quarter = quarterStart(month);
  const qMonths = [0, 1, 2].map((i) => addMonths(quarter, i));
  const [monthRows, health, budget, agreements] = await Promise.all([
    Promise.all(qMonths.map((m) => planRows(sql, tenantId, m, counterpartyId).then((r) => ({ m, row: r.rows[0] ?? null })))),
    healthRows(sql, tenantId, counterpartyId),
    budgetRows(sql, tenantId, Number(today.slice(0, 4)), counterpartyId),
    sql`
      select * from agreements
      where tenant_id = ${tenantId} and counterparty_id = ${counterpartyId} and status = 'agreed'
        and valid_from <= ${today}::date and valid_to >= ${today}::date and (cancelled_from is null or cancelled_from > ${today}::date)
      order by valid_to`,
  ]);

  const cur = monthRows.find((x) => x.m === month)?.row ?? null;
  const monthPlan = cur ? sellinPlanOf(cur) : null;
  const q = monthRows.reduce(
    (s, x) => ({ plan: s.plan + (x.row ? sellinPlanOf(x.row) ?? 0 : 0), fact: s.fact + (x.row?.sellin_fact ?? 0), hasPlan: s.hasPlan || (x.row ? sellinPlanOf(x.row) !== null : false) }),
    { plan: 0, fact: 0, hasPlan: false },
  );
  const qElapsed = qMonths.reduce((s, m) => s + monthElapsed(m), 0) / 3;

  const commitments = (
    await Promise.all(
      agreements.map(async (a) => {
        const p = await commitmentProgress(sql, a);
        return p ? { number: a.number as string, title: (a.title as string | null) ?? KINDS[a.kind as string]?.label ?? 'Соглашение', kind: a.kind as string, valid_to: a.valid_to as string, value_pct: a.value_pct, ...p } : null;
      }),
    )
  ).filter((x): x is NonNullable<typeof x> => x !== null);
  const budgets = agreements.filter((a) => KINDS[a.kind as string]?.budget).map((a) => ({ number: a.number as string, title: (a.title as string | null) ?? KINDS[a.kind as string].label, budget: a.budget_kzt as string | null }));

  const h = health[0] ?? null;
  const missingIds = h?.msl?.missing ?? [];
  const missing = missingIds.length
    ? await sql`select id, name from products where id = any(${missingIds}::uuid[]) order by name`
    : [];

  return {
    month, quarter, qMonths,
    monthPlan, monthFact: cur?.sellin_fact ?? 0, monthElapsed: monthElapsed(month),
    akb: cur ? { plan: cur.akb_plan, fact: cur.akb_fact } : null,
    qPlan: q.hasPlan ? q.plan : null, qFact: q.fact, qElapsed,
    commitments, budgets,
    msl: h?.msl ?? null, missing: missing.map((r) => ({ id: r.id as string, name: r.name as string })),
    stockDays: h?.stockDays ?? null, stockDate: h?.stockDate ?? null,
    budget: budget.rows[0] ?? null,
  };
}
