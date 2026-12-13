// Подбор заказа: по бюджету (сумма или тоннаж — для новых клиентов) и по остаткам (чтобы не было out of stock на полках).
import type { Sql } from '../db';
import { todayKz } from '../money';
import type { CatalogItem } from './catalog';
import { roundToBox, roundUpToBox, unitWeight } from './packaging';

/**
 * Продажи по товарам за последние `days` дней, в единицах номенклатуры: отгрузки из 1С,
 * а если их нет — заказы портала (кроме отменённых). С counterpartyId — только этого клиента.
 */
export async function soldQty(sql: Sql, tenantId: string, days: number, counterpartyId?: string): Promise<Map<string, number>> {
  const from = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  const ship = await sql`
    select sl.product_id, sum(sl.qty) as qty
    from shipment_lines sl join documents d on d.id = sl.document_id
    where d.tenant_id = ${tenantId} and d.kind = 'shipment' and d.deleted = false and d.doc_date >= ${from}
      ${counterpartyId ? sql`and d.counterparty_id = ${counterpartyId}` : sql``}
    group by sl.product_id`;
  const rows = ship.length > 0 ? ship : await sql`
    select l.product_id, sum(l.qty) as qty
    from order_lines l join orders o on o.id = l.order_id
    where o.tenant_id = ${tenantId} and o.order_date >= ${from}
      and o.status not in ('draft', 'rejected', 'cancelled')
      ${counterpartyId ? sql`and o.counterparty_id = ${counterpartyId}` : sql``}
    group by l.product_id`;
  return new Map(rows.map((r) => [r.product_id as string, Number(r.qty)]));
}

export type PickLine = { item: CatalogItem; qty: number; note?: string };

/**
 * По бюджету: самые продаваемые позиции (по весу продаж всех клиентов за полгода) в пропорции продаж,
 * количество — целыми коробками. Без истории продаж — поровну по первым позициям каталога.
 */
export async function pickByBudget(
  sql: Sql, tenantId: string, catalog: CatalogItem[],
  target: { kind: 'amount' | 'kg'; value: number; positions: number },
): Promise<{ lines: PickLine[]; basedOnSales: boolean }> {
  const sold = await soldQty(sql, tenantId, 180);
  const usable = catalog.filter((i) => target.kind === 'amount' ? Number(i.price) > 0 : unitWeight(i) !== null);
  const weightOf = (i: CatalogItem) => (sold.get(i.product_id) ?? 0) * (unitWeight(i) ?? 1);
  const ranked = usable.filter((i) => weightOf(i) > 0).sort((a, b) => weightOf(b) - weightOf(a));
  const basedOnSales = ranked.length > 0;
  const chosen = (basedOnSales ? ranked : usable).slice(0, Math.max(1, target.positions));
  const sum = chosen.reduce((s, i) => s + (basedOnSales ? weightOf(i) : 1), 0);

  const lines = chosen.map((item) => {
    const share = (basedOnSales ? weightOf(item) : 1) / sum;
    const raw = target.kind === 'amount'
      ? (target.value * share) / Number(item.price)
      : (target.value * share) / (unitWeight(item) ?? 1);
    return { item, qty: roundToBox(raw, item) };
  });
  return { lines: lines.filter((l) => l.qty > 0), basedOnSales };
}

/**
 * По остаткам: средние продажи клиента в день (его закупки за 90 дней) × целевой запас в днях − остаток,
 * вверх до целой коробки. Позиция без истории закупок получает 0 — клиент может добавить её сам.
 */
export async function suggestByStock(
  sql: Sql, tenantId: string, counterpartyId: string, catalog: CatalogItem[],
  stock: Map<string, number>, coverDays: number,
) {
  const sold = await soldQty(sql, tenantId, 90, counterpartyId);
  return catalog
    .filter((i) => stock.has(i.product_id) || sold.has(i.product_id))
    .map((item) => {
      const daily = (sold.get(item.product_id) ?? 0) / 90;
      const have = stock.get(item.product_id) ?? 0;
      const need = daily * coverDays - have;
      return {
        item,
        stock: have,
        daily,
        daysLeft: daily > 0 ? have / daily : null,
        qty: need > 0 ? roundUpToBox(need, item) : 0,
      };
    });
}

export async function saveStockReport(
  sql: Sql, user: { user_id: string; tenant_id: string; counterparty_id: string }, contractId: string, coverDays: number,
  lines: { product_id: string; stock: number; daily: number; qty: number }[],
): Promise<string> {
  return sql.begin(async (tx) => {
    const [r] = await tx`
      insert into stock_reports (tenant_id, counterparty_id, contract_id, report_date, cover_days, created_by)
      values (${user.tenant_id}, ${user.counterparty_id}, ${contractId}, ${todayKz()}, ${coverDays}, ${user.user_id})
      returning id`;
    for (const l of lines) {
      await tx`insert into stock_report_lines (report_id, product_id, stock_qty, daily_qty, suggested)
               values (${r.id}, ${l.product_id}, ${l.stock.toFixed(3)}, ${l.daily.toFixed(3)}, ${l.qty.toFixed(3)})`;
    }
    return r.id as string;
  });
}

/** Число в количество для numeric(15,3): без экспоненты и лишних знаков. */
export const qtyStr = (n: number) => String(Math.round(n * 1000) / 1000);
