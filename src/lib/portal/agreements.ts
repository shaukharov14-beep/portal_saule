import type { Sql } from '../db';
import { fmtDate } from '../money';
import { budgetUse, commitmentProgress, listReports } from './marketing';

/** Фактическое состояние соглашения на дату: действует ли скидка сейчас. */
export function agreementState(a: { status: string; client_accepted_at?: unknown; factory_accepted_at?: unknown; valid_from: Date | string; valid_to: Date | string; cancelled_from: Date | string | null },
  today = new Date().toISOString().slice(0, 10)): { label: string; tone: string } {
  const day = (d: Date | string) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
  if (a.status !== 'agreed') {
    const tone = a.status === 'rejected' || a.status === 'cancelled' ? 'muted' : 'warn';
    const waiting = ['sent', 'counter', 'accepted_one'].includes(a.status) && a.client_accepted_at !== undefined
      ? (!a.client_accepted_at ? ' · ждёт клиента' : !a.factory_accepted_at ? ' · ждёт фабрику' : '') : '';
    const base = { draft: 'Черновик', sent: 'На согласовании', counter: 'Встречное предложение', accepted_one: 'На согласовании', rejected: 'Отклонено', cancelled: 'Отменено' }[a.status] ?? a.status;
    return { label: base + waiting, tone };
  }
  if (a.cancelled_from && today >= day(a.cancelled_from)) return { label: `Отменено с ${fmtDate(a.cancelled_from)}`, tone: 'muted' };
  if (today < day(a.valid_from)) return { label: 'Начнёт действовать', tone: 'info' };
  if (today > day(a.valid_to)) return { label: 'Истекло', tone: 'muted' };
  return { label: 'Действует', tone: 'ok' };
}

/** Соглашения с кратким описанием охвата. Если указан counterpartyId — только этого контрагента. */
export async function listAgreements(sql: Sql, tenantId: string, counterpartyId?: string) {
  return sql`
    select a.id, a.number, a.kind, a.title, a.budget_kzt, a.client_accepted_at, a.factory_accepted_at,
           a.scope, a.value_pct, a.valid_from, a.valid_to, a.status, a.initiator,
           a.cancelled_from, a.created_at, cp.id as cp_id, cp.name as counterparty_name,
           (select string_agg(c.number || ' · ' || c.currency, ', ' order by c.number)
              from agreement_contracts ac join contracts c on c.id = ac.contract_id
             where ac.agreement_id = a.id) as contracts,
           (select string_agg(coalesce(p.name, g.group_name, ai.group_guid_1c), ', ' order by coalesce(p.name, g.group_name))
              from agreement_items ai
              left join products p on p.id = ai.product_id
              left join lateral (select group_name from products
                                  where tenant_id = a.tenant_id and group_guid_1c = ai.group_guid_1c and group_name is not null
                                  limit 1) g on ai.group_guid_1c is not null
             where ai.agreement_id = a.id) as items
    from agreements a join counterparties cp on cp.id = a.counterparty_id
    where a.tenant_id = ${tenantId}
      ${counterpartyId ? sql`and a.counterparty_id = ${counterpartyId}` : sql``}
    order by (a.status = 'agreed' and current_date between a.valid_from and a.valid_to
              and (a.cancelled_from is null or current_date < a.cancelled_from)) desc,
             a.valid_to desc, a.number desc
    limit 300`;
}

/** Соглашение целиком: охват, договоры, история переговоров, заказы, где скидка применена. */
export async function loadAgreement(sql: Sql, tenantId: string, number: string, counterpartyId?: string) {
  const [a] = await sql`
    select a.*, cp.name as counterparty_name from agreements a
    join counterparties cp on cp.id = a.counterparty_id
    where a.tenant_id = ${tenantId} and a.number = ${number}
      ${counterpartyId ? sql`and a.counterparty_id = ${counterpartyId}` : sql``}`;
  if (!a) return null;
  const [items, contracts, messages, orders] = await Promise.all([
    sql`select ai.id, ai.product_id, ai.price, p.name, p.sku, ai.group_guid_1c,
               g.group_name, g.n as group_size
        from agreement_items ai
        left join products p on p.id = ai.product_id
        left join lateral (select max(group_name) as group_name, count(*)::int as n from products
                            where tenant_id = ${tenantId} and group_guid_1c = ai.group_guid_1c and active) g
               on ai.group_guid_1c is not null
        where ai.agreement_id = ${a.id} order by coalesce(p.name, g.group_name)`,
    sql`select c.number, c.currency from agreement_contracts ac join contracts c on c.id = ac.contract_id
        where ac.agreement_id = ${a.id} order by c.number`,
    sql`select m.*, p.full_name from agreement_messages m left join profiles p on p.user_id = m.author_user_id
        where m.agreement_id = ${a.id} order by m.created_at, m.id`,
    sql`select o.number, o.order_date, o.status, o.currency,
               round(sum(l.qty * l.base_price - l.amount), 2) as saved
        from order_lines l join orders o on o.id = l.order_id
        where l.agreement_id = ${a.id} and o.status not in ('draft', 'rejected', 'cancelled')
        group by o.id order by o.order_date desc, o.number desc limit 100`,
  ]);
  const [progress, budget, reports] = await Promise.all([
    commitmentProgress(sql, a),
    a.budget_kzt ? budgetUse(sql, a.id, a.budget_kzt) : Promise.resolve(null),
    listReports(sql, a.id),
  ]);
  return { agreement: a, items, contracts, messages, orders, progress, budget, reports };
}

export type LoadedAgreement = NonNullable<Awaited<ReturnType<typeof loadAgreement>>>;
