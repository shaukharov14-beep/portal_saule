// Маркетинговый бюджет как % оборота: клиенту начисляется бюджет = % × выручка без НДС с начала года.
// % — общий (analytics_settings.mkt_budget_pct, по умолчанию 3) или свой у клиента (crm_accounts.mkt_budget_pct).
// Освоение — маркетинговые затраты (marketing_expenses): «факт» до сегодняшнего дня и «план» до конца года.
import type { Sql } from '../db';
import { todayKz } from '../money';
import { getSettings, salesByMonth } from './analytics';
import { missingMigration } from './msl';
import { PortalError } from './orders';

type Actor = { user_id: string; tenant_id: string };

export type BudgetRow = {
  id: string; name: string; owner_name: string | null; own_pct: number | null; pct: number;
  revenue: number;          // ₸ без НДС с начала года
  accrued: number;          // начислено: pct × revenue
  year_budget: number | null; // ориентир на год: pct × выручка прошлого года × (1 + прирост плана)
  fact: number;             // освоено (факт затрат до сегодня)
  plan: number;             // запланировано (план затрат на весь год)
  left: number;             // осталось: начислено − освоено
  use: number | null;       // освоение: факт / начислено
};

async function budgetPcts(sql: Sql, tenantId: string): Promise<{ global: number; own: Map<string, number>; migrated: boolean }> {
  try {
    const [[s], own] = await Promise.all([
      sql`select mkt_budget_pct from analytics_settings where tenant_id = ${tenantId}`,
      sql`select counterparty_id, mkt_budget_pct from crm_accounts where tenant_id = ${tenantId} and mkt_budget_pct is not null`,
    ]);
    return { global: s ? Number(s.mkt_budget_pct) : 3, own: new Map(own.map((r) => [r.counterparty_id as string, Number(r.mkt_budget_pct)])), migrated: true };
  } catch (e) {
    if (!missingMigration(e)) throw e;
    return { global: 3, own: new Map(), migrated: false };
  }
}

export async function budgetRows(sql: Sql, tenantId: string, year: number, counterpartyId?: string) {
  const today = todayKz();
  const y0 = `${year}-01-01`;
  const yEnd = `${year}-12-31`;
  const factTo = today < yEnd ? today : yEnd;
  const nextMonth = (() => {
    const [yy, mm] = factTo.split('-').map(Number);
    return mm === 12 ? `${yy + 1}-01-01` : `${yy}-${String(mm + 1).padStart(2, '0')}-01`;
  })();
  const settings = await getSettings(sql, tenantId);
  const { global, own, migrated } = await budgetPcts(sql, tenantId);
  const one = counterpartyId ? sql`and cp.id = ${counterpartyId}` : sql``;
  const [clients, cur, prev, spend] = await Promise.all([
    sql`
      select cp.id, cp.name, ow.full_name as owner_name from counterparties cp
      left join crm_accounts a on a.counterparty_id = cp.id
      left join profiles ow on ow.user_id = a.owner_user_id
      where cp.tenant_id = ${tenantId} and not cp.deleted and cp.client_since is not null and not cp.sales_excluded ${one}
      order by cp.name`,
    today >= y0 ? salesByMonth(sql, tenantId, y0, nextMonth, settings.amounts_include_vat) : Promise.resolve([]),
    salesByMonth(sql, tenantId, `${year - 1}-01-01`, y0, settings.amounts_include_vat),
    sql`
      select counterparty_id as cp,
             coalesce(sum(amount_kzt * (least(period_to, ${factTo}::date) - greatest(period_from, ${y0}::date) + 1)::numeric
                 / (period_to - period_from + 1)) filter (where status = 'fact' and period_from <= ${factTo}::date), 0) as fact,
             coalesce(sum(amount_kzt * (least(period_to, ${yEnd}::date) - greatest(period_from, ${y0}::date) + 1)::numeric
                 / (period_to - period_from + 1)) filter (where status = 'plan'), 0) as plan
      from marketing_expenses
      where tenant_id = ${tenantId} and deleted_at is null and period_from <= ${yEnd}::date and period_to >= ${y0}::date
      group by counterparty_id`,
  ]);
  const sum = (rows: readonly { cp: string; rev: unknown }[]) => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(r.cp, (m.get(r.cp) ?? 0) + Number(r.rev ?? 0));
    return m;
  };
  const revCur = sum(cur as unknown as { cp: string; rev: unknown }[]);
  const revPrev = sum(prev as unknown as { cp: string; rev: unknown }[]);
  const spendBy = new Map(spend.map((r) => [r.cp as string, r]));
  const k = 1 + settings.plan_growth_pct / 100;

  const rows: BudgetRow[] = clients.map((c) => {
    const pct = own.get(c.id) ?? global;
    const revenue = revCur.get(c.id) ?? 0;
    const accrued = (revenue * pct) / 100;
    const last = revPrev.get(c.id);
    const s = spendBy.get(c.id);
    const fact = Number(s?.fact ?? 0);
    const plan = Number(s?.plan ?? 0);
    return {
      id: c.id, name: c.name, owner_name: c.owner_name, own_pct: own.get(c.id) ?? null, pct,
      revenue, accrued, year_budget: last ? (last * k * pct) / 100 : null,
      fact, plan, left: accrued - fact, use: accrued > 0 ? fact / accrued : fact > 0 ? null : 0,
    };
  });
  return { rows, globalPct: global, migrated, factTo };
}

const pctOf = (v: FormDataEntryValue | null) => {
  const s = String(v ?? '').replace(/\s/g, '').replace(',', '.');
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || n > 50) throw new PortalError('Процент бюджета — число от 0 до 50');
  return Math.round(n * 100) / 100;
};

/** Общий % (без counterparty_id) или свой % клиента (пусто — вернуть общий). */
export async function saveBudgetPct(sql: Sql, user: Actor, form: FormData): Promise<string> {
  const id = String(form.get('counterparty_id') ?? '');
  const pct = pctOf(form.get('pct'));
  if (!id) {
    if (pct === null) throw new PortalError('Укажите общий процент бюджета');
    await sql`
      insert into analytics_settings (tenant_id, mkt_budget_pct, updated_at, updated_by) values (${user.tenant_id}, ${pct}, now(), ${user.user_id})
      on conflict (tenant_id) do update set mkt_budget_pct = excluded.mkt_budget_pct, updated_at = now(), updated_by = excluded.updated_by`;
    return `Общий бюджет: ${pct.toLocaleString('ru-RU')}% оборота`;
  }
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new PortalError('Клиент не найден');
  const [cp] = await sql`select id from counterparties where id = ${id} and tenant_id = ${user.tenant_id} and not deleted`;
  if (!cp) throw new PortalError('Клиент не найден');
  await sql`
    insert into crm_accounts (counterparty_id, tenant_id, mkt_budget_pct, updated_by) values (${id}, ${user.tenant_id}, ${pct}, ${user.user_id})
    on conflict (counterparty_id) do update set mkt_budget_pct = excluded.mkt_budget_pct, updated_at = now(), updated_by = excluded.updated_by`;
  return pct === null ? 'Клиенту возвращён общий процент' : `Клиенту установлен свой процент: ${pct.toLocaleString('ru-RU')}%`;
}
