// Каскад целей OKR → KPI: цель компании на квартал → планы менеджеров → планы дистрибьюторов (CRM → План и KPI).
// Цель квартала (company_goals) задаёт руководитель: формулировка (Objective) и измеримые результаты (Key Results):
// sell-in в тоннах, средний охват обязательного ассортимента, число активных клиентов.
// План менеджера — сумма месячных планов sell-in его дистрибьюторов за 3 месяца квартала.
import type { Sql } from '../db';
import { addMonths, currentMonth } from './crm';
import { healthRows } from './health';
import { missingMigration } from './msl';
import { PortalError } from './orders';
import { monthElapsed, planRows, sellinPlanOf } from './plans';

type Actor = { user_id: string; tenant_id: string };

export const quarterStart = (month: string) => {
  const m = Number(month.slice(5, 7));
  return `${month.slice(0, 4)}-${String(m - ((m - 1) % 3)).padStart(2, '0')}-01`;
};
export const quarterLabel = (q: string) => `${Math.floor((Number(q.slice(5, 7)) - 1) / 3) + 1} квартал ${q.slice(0, 4)}`;

/** «2026-Q4» или «2026-10» → первый день квартала. */
export function parseQuarter(v: string | undefined | null): string {
  const s = String(v ?? '');
  const q = /^(\d{4})-Q([1-4])$/.exec(s);
  if (q) return `${q[1]}-${String((Number(q[2]) - 1) * 3 + 1).padStart(2, '0')}-01`;
  if (/^\d{4}-\d{2}(-\d{2})?$/.test(s)) return quarterStart(s.slice(0, 7) + '-01');
  return quarterStart(currentMonth());
}
export const quarterKey = (q: string) => `${q.slice(0, 4)}-Q${Math.floor((Number(q.slice(5, 7)) - 1) / 3) + 1}`;

export type Goal = { title: string; sellin_kg: number | null; msl_pct: number | null; active_clients: number | null };

export type CascadeClient = {
  id: string; name: string; plan: number | null; fact: number; active: boolean; msl: number | null; stage: string;
};
export type CascadeOwner = { owner: string; plan: number; fact: number; clients: CascadeClient[]; active: number; msl: number | null };

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export async function cascade(sql: Sql, tenantId: string, quarter: string) {
  const months = [0, 1, 2].map((i) => addMonths(quarter, i));
  let goal: Goal | null = null;
  let migrated = true;
  try {
    const [g] = await sql`select title, sellin_kg, msl_pct, active_clients from company_goals where tenant_id = ${tenantId} and quarter = ${quarter}`;
    if (g) goal = { title: g.title, sellin_kg: g.sellin_kg === null ? null : Number(g.sellin_kg), msl_pct: g.msl_pct === null ? null : Number(g.msl_pct), active_clients: g.active_clients };
  } catch (e) {
    if (!missingMigration(e)) throw e;
    migrated = false;
  }
  const [plans, health] = await Promise.all([
    Promise.all(months.map((m) => planRows(sql, tenantId, m).then((r) => r.rows))),
    healthRows(sql, tenantId),
  ]);
  const mslBy = new Map(health.map((h) => [h.id, h.msl?.total ? h.msl.pct : null]));

  const byCp = new Map<string, CascadeClient & { owner: string }>();
  for (const rows of plans) {
    for (const r of rows) {
      const c = byCp.get(r.id) ?? { id: r.id, name: r.name, owner: r.owner_name ?? 'Без ответственного', plan: null, fact: 0, active: false, msl: mslBy.get(r.id) ?? null, stage: r.stage };
      const p = sellinPlanOf(r);
      if (p !== null) c.plan = (c.plan ?? 0) + p;
      c.fact += r.sellin_fact;
      if (r.sellin_fact > 0) c.active = true;
      byCp.set(r.id, c);
    }
  }
  const owners = new Map<string, CascadeOwner>();
  for (const c of byCp.values()) {
    const o = owners.get(c.owner) ?? { owner: c.owner, plan: 0, fact: 0, clients: [], active: 0, msl: null };
    o.plan += c.plan ?? 0;
    o.fact += c.fact;
    if (c.active) o.active += 1;
    o.clients.push(c);
    owners.set(c.owner, o);
  }
  for (const o of owners.values()) {
    o.msl = avg(o.clients.map((c) => c.msl).filter((x): x is number => x !== null));
    o.clients.sort((a, b) => (b.plan ?? 0) - (a.plan ?? 0) || a.name.localeCompare(b.name, 'ru'));
  }
  const list = [...owners.values()].sort((a, b) => b.plan - a.plan);
  const clients = [...byCp.values()];
  const total = {
    plan: list.reduce((s, o) => s + o.plan, 0),
    fact: list.reduce((s, o) => s + o.fact, 0),
    active: clients.filter((c) => c.active).length,
    msl: avg(clients.map((c) => c.msl).filter((x): x is number => x !== null)),
  };
  const elapsed = months.reduce((s, m) => s + monthElapsed(m), 0) / 3;
  return { goal, migrated, owners: list, total, elapsed, months };
}

const num = (v: FormDataEntryValue | null, max: number, label: string) => {
  const s = String(v ?? '').replace(/\s/g, '').replace(',', '.');
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || n > max) throw new PortalError(`${label}: укажите число от 0 до ${max.toLocaleString('ru-RU')}`);
  return n;
};

export async function saveGoal(sql: Sql, user: Actor, form: FormData) {
  const quarter = parseQuarter(String(form.get('quarter') ?? ''));
  const title = String(form.get('title') ?? '').trim().slice(0, 300);
  if (!title) throw new PortalError('Сформулируйте цель квартала');
  const tonnes = num(form.get('sellin_t'), 1_000_000, 'Sell-in');
  const msl = num(form.get('msl_pct'), 100, 'Обязательный ассортимент');
  const active = num(form.get('active_clients'), 100_000, 'Активные клиенты');
  if (active !== null && !Number.isInteger(active)) throw new PortalError('Активные клиенты — целое число');
  await sql`
    insert into company_goals (tenant_id, quarter, title, sellin_kg, msl_pct, active_clients, updated_by)
    values (${user.tenant_id}, ${quarter}, ${title}, ${tonnes === null ? null : Math.round(tonnes * 1000)}, ${msl}, ${active}, ${user.user_id})
    on conflict (tenant_id, quarter) do update set title = excluded.title, sellin_kg = excluded.sellin_kg, msl_pct = excluded.msl_pct,
      active_clients = excluded.active_clients, updated_at = now(), updated_by = excluded.updated_by`;
}
