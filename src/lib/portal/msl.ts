// Обязательный ассортимент (MSL, must-stock list): SKU, которые должны быть у каждого клиента.
// Список ведётся для всех ('*') и, при необходимости, отдельно для группы покупателей 1С (counterparties.channel):
// у клиента действует список его группы, если он задан, иначе общий.
// Выполнение — доля SKU списка, которые клиент закупал за последние 90 дней (по продажам sales_lines).
import type { Sql } from '../db';
import { plusDays, todayKz } from '../money';
import { PortalError } from './orders';

type Actor = { user_id: string; tenant_id: string };

export const ALL_SCOPE = '*';
const UUID = /^[0-9a-f-]{36}$/i;

/** Миграция 0018 ещё не выполнена: таблицы или колонки нет. */
export function missingMigration(e: unknown): boolean {
  const code = (e as { code?: string })?.code;
  return code === '42P01' || code === '42703';
}

/** Списки MSL: группа → набор товаров. */
export async function mslLists(sql: Sql, tenantId: string): Promise<Map<string, Set<string>>> {
  const rows = await sql`select scope, product_id from msl_items where tenant_id = ${tenantId}`;
  const m = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!m.has(r.scope)) m.set(r.scope, new Set());
    m.get(r.scope)!.add(r.product_id as string);
  }
  return m;
}

export function mslFor(lists: Map<string, Set<string>>, channel: string | null): { scope: string; items: Set<string> } {
  const own = channel ? lists.get(channel) : undefined;
  if (own && own.size) return { scope: channel!, items: own };
  return { scope: ALL_SCOPE, items: lists.get(ALL_SCOPE) ?? new Set() };
}

export type MslStatus = { have: number; total: number; pct: number | null; missing: string[]; scope: string };

export function mslStatus(lists: Map<string, Set<string>>, channel: string | null, bought: Set<string>): MslStatus {
  const { scope, items } = mslFor(lists, channel);
  const missing = [...items].filter((p) => !bought.has(p));
  const total = items.size;
  return { have: total - missing.length, total, pct: total ? (total - missing.length) / total : null, missing, scope };
}

/** Группы покупателей 1С, по которым можно вести отдельный список. */
export async function mslScopes(sql: Sql, tenantId: string): Promise<string[]> {
  const rows = await sql`
    select distinct channel from counterparties
    where tenant_id = ${tenantId} and not deleted and channel is not null and trim(channel) <> '' order by channel`;
  return rows.map((r) => r.channel as string);
}

export type MslProduct = {
  id: string; name: string; group_name: string | null; novelty: boolean;
  in_list: boolean; buyers: number; clients: number; kg90: number; share: number;
};

/** Товары для выбора в список: сколько клиентов группы закупали товар за 90 дней и его доля в килограммах. */
export async function mslProducts(sql: Sql, tenantId: string, scope: string): Promise<MslProduct[]> {
  const since = plusDays(todayKz(), -90);
  const inScope = scope === ALL_SCOPE ? sql`true` : sql`cp.channel = ${scope}`;
  const [{ clients }] = await sql`
    select count(*)::int as clients from counterparties cp
    where cp.tenant_id = ${tenantId} and not cp.deleted and cp.client_since is not null and not cp.sales_excluded and ${inScope}`;
  const rows = await sql`
    with s as (
      select l.product_id, count(distinct l.counterparty_id)::int as buyers, sum(l.weight_kg) as kg
      from sales_lines l join counterparties cp on cp.id = l.counterparty_id
      where l.tenant_id = ${tenantId} and l.day >= ${since} and l.qty > 0 and not cp.sales_excluded and ${inScope}
      group by l.product_id
    )
    select p.id, p.name, p.group_name, p.is_new as novelty,
           exists (select 1 from msl_items m where m.tenant_id = ${tenantId} and m.scope = ${scope} and m.product_id = p.id) as in_list,
           coalesce(s.buyers, 0) as buyers, coalesce(s.kg, 0) as kg
    from products p left join s on s.product_id = p.id
    where p.tenant_id = ${tenantId} and p.active
      and (s.product_id is not null
           or exists (select 1 from msl_items m where m.tenant_id = ${tenantId} and m.product_id = p.id)
           or exists (select 1 from price_items pi where pi.tenant_id = ${tenantId} and pi.product_id = p.id))
    order by coalesce(s.kg, 0) desc, p.name`;
  const totalKg = rows.reduce((s, r) => s + Number(r.kg), 0);
  return rows.map((r) => ({
    id: r.id, name: r.name, group_name: r.group_name, novelty: r.novelty, in_list: r.in_list,
    buyers: r.buyers, clients, kg90: Number(r.kg), share: totalKg ? Number(r.kg) / totalKg : 0,
  }));
}

export async function saveMsl(sql: Sql, user: Actor, form: FormData): Promise<number> {
  const scope = String(form.get('scope') ?? ALL_SCOPE).trim().slice(0, 200) || ALL_SCOPE;
  if (scope !== ALL_SCOPE && !(await mslScopes(sql, user.tenant_id)).includes(scope)) throw new PortalError('Нет такой группы покупателей');
  const ids = [...new Set(form.getAll('pid').map(String).filter((x) => UUID.test(x)))];
  const known = (await sql`select id from products where tenant_id = ${user.tenant_id} and id = any(${ids}::uuid[])`).map((r) => r.id as string);
  await sql.begin(async (tx) => {
    await tx`delete from msl_items where tenant_id = ${user.tenant_id} and scope = ${scope} and not (product_id = any(${known}::uuid[]))`;
    for (const id of known) {
      await tx`insert into msl_items (tenant_id, scope, product_id, added_by) values (${user.tenant_id}, ${scope}, ${id}, ${user.user_id})
               on conflict do nothing`;
    }
  });
  return known.length;
}
