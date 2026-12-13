import type { Sql } from '../db';
import { listOrderFiles, readiness } from './orderflow';

/** Заказ целиком. Если указан counterpartyId — только заказ этого контрагента. */
export async function loadOrder(sql: Sql, tenantId: string, number: string, counterpartyId?: string) {
  const [order] = await sql`
    select o.*, c.number as contract_number, cp.name as counterparty_name, cp.id as cp_id,
           cr.full_name as created_by_name, cf.full_name as confirmed_by_name
    from orders o
    join contracts c on c.id = o.contract_id
    join counterparties cp on cp.id = o.counterparty_id
    left join profiles cr on cr.user_id = o.created_by
    left join profiles cf on cf.user_id = o.confirmed_by
    where o.tenant_id = ${tenantId} and o.number = ${number}
      ${counterpartyId ? sql`and o.counterparty_id = ${counterpartyId}` : sql``}`;
  if (!order) return null;
  const [lines, history, documents] = await Promise.all([
    sql`select l.*, p.name, p.sku, p.unit, p.pack_qty, p.boxes_per_pallet, p.box_volume_m3, p.weight_gross, p.weight_net,
               a.number as agreement_number
        from order_lines l join products p on p.id = l.product_id
        left join agreements a on a.id = l.agreement_id
        where l.order_id = ${order.id} order by l.line_no`,
    sql`select h.*, p.full_name from order_status_history h
        left join profiles p on h.actor ~ ':' and p.user_id::text = split_part(h.actor, ':', 2)
        where h.order_id = ${order.id} order by h.created_at, h.id`,
    sql`select id, kind, number, doc_date, amount, currency, status, file_id from documents
        where order_id = ${order.id} and deleted = false order by doc_date nulls last, created_at`,
  ]);
  const files = await listOrderFiles(sql, order.id);
  const ready = await readiness(sql, order as never, files as never);
  return { order, lines, history, documents, files, ready };
}

export type LoadedOrder = NonNullable<Awaited<ReturnType<typeof loadOrder>>>;
