import type { Sql, Tx } from '../db';
import { applyDiscount, centsToString, toCents } from '../money';

export type Contract = {
  id: string;
  number: string;
  contract_date: Date | null;
  currency: string;
  price_type_id: string | null;
  price_type_name: string | null;
  payment_delay_days: number;
  credit_limit: string | null;
  incoterms: string | null;
  delivery_point: string | null;
};

/** Действующие договоры контрагента: по ним видны каталог, корзина и баланс. */
export async function clientContracts(sql: Sql, tenantId: string, counterpartyId: string): Promise<Contract[]> {
  return (await sql`
    select c.id, c.number, c.contract_date, c.currency, c.price_type_id, pt.name as price_type_name,
           c.payment_delay_days, c.credit_limit, c.incoterms, c.delivery_point
    from contracts c
    left join price_types pt on pt.id = c.price_type_id
    where c.tenant_id = ${tenantId} and c.counterparty_id = ${counterpartyId} and c.active
    order by c.currency = 'KZT' desc, c.contract_date desc nulls last, c.number`) as unknown as Contract[];
}

export type CatalogItem = {
  product_id: string;
  sku: string | null;
  name: string;
  group_guid_1c: string | null;
  group_name: string | null;
  unit: string;
  pack_qty: string | null;
  boxes_per_pallet: number | null;
  box_volume_m3: string | null;
  weight_gross: string | null;
  weight_net: string | null;
  image_path: string | null;
  is_new: boolean;
  base_price: string;      // цена по типу цен договора на дату
  discount_pct: string;    // максимальная действующая скидка (не суммируется)
  agreement_id: string | null;
  agreement_number: string | null;
  price: string;           // итоговая цена
};

type Discount = { pct: string; agreement_id: string; number: string };
type Special = { price: bigint; agreement_id: string; number: string };

const better = (cur: Discount | undefined, pct: string, a: { id: string; number: string }) =>
  !cur || toCents(pct) > toCents(cur.pct) ? { pct, agreement_id: a.id, number: a.number } : cur;

/** Скидка в % (до сотых), которой равна спеццена: для показа и для 1С (итоговая цена — сама спеццена). */
function pctOf(base: bigint, price: bigint): string {
  if (base <= 0n) return '0';
  const bp = ((base - price) * 10000n + base / 2n) / base; // сотые доли процента
  return centsToString(bp < 0n ? 0n : bp > 9999n ? 9999n : bp);
}

/**
 * Каталог договора на дату: базовая цена — последняя цена типа цен договора с valid_from ≤ даты,
 * скидка — максимальная из согласованных соглашений, действующих на дату (по SKU, группе или на всё).
 * Товары без цены в каталог не попадают.
 */
export async function catalogFor(
  sql: Sql | Tx,
  tenantId: string,
  contract: { id: string; price_type_id: string | null },
  date: string,
  productIds?: string[],
): Promise<CatalogItem[]> {
  if (!contract.price_type_id) return [];
  const only = productIds && productIds.length > 0 ? productIds : null;
  if (productIds && !only) return [];

  const rows = await sql`
    select p.id as product_id, p.sku, p.name, p.group_guid_1c, p.group_name, p.unit, p.pack_qty, p.boxes_per_pallet, p.box_volume_m3,
           p.weight_gross, p.weight_net, p.image_path, p.is_new,
           pr.price as base_price
    from products p
    join lateral (
      select price from prices
      where price_type_id = ${contract.price_type_id} and product_id = p.id and valid_from <= ${date}
      order by valid_from desc limit 1
    ) pr on true
    where p.tenant_id = ${tenantId} and p.active
      ${only ? sql`and p.id in ${sql(only)}` : sql``}
    order by p.group_name nulls last, p.name`;

  const disc = await sql`
    select a.id, a.number, a.kind, a.scope, a.value_pct, ai.product_id, ai.group_guid_1c, ai.price
    from agreements a
    join agreement_contracts ac on ac.agreement_id = a.id and ac.contract_id = ${contract.id}
    left join agreement_items ai on ai.agreement_id = a.id
    where a.tenant_id = ${tenantId} and a.status = 'agreed' and a.kind in ('discount', 'special_price')
      and ${date}::date between a.valid_from and a.valid_to
      and (a.cancelled_from is null or ${date}::date < a.cancelled_from)`;

  // Скидки %: по SKU, группе или на всё. Спеццены: цена на конкретный SKU.
  let all: Discount | undefined;
  const bySku = new Map<string, Discount>();
  const byGroup = new Map<string, Discount>();
  const special = new Map<string, Special[]>();
  for (const d of disc) {
    if (d.kind === 'special_price') {
      if (d.product_id && d.price !== null) {
        const list = special.get(d.product_id) ?? [];
        list.push({ price: toCents(String(d.price)), agreement_id: d.id, number: d.number });
        special.set(d.product_id, list);
      }
      continue;
    }
    const pct = String(d.value_pct);
    if (d.scope === 'all') all = better(all, pct, d as never);
    else if (d.product_id) bySku.set(d.product_id, better(bySku.get(d.product_id), pct, d as never));
    else if (d.group_guid_1c) byGroup.set(d.group_guid_1c, better(byGroup.get(d.group_guid_1c), pct, d as never));
  }

  return rows.map((r) => {
    let best: Discount | undefined = all;
    const s = bySku.get(r.product_id);
    if (s) best = better(best, s.pct, { id: s.agreement_id, number: s.number });
    const g = r.group_guid_1c ? byGroup.get(r.group_guid_1c) : undefined;
    if (g) best = better(best, g.pct, { id: g.agreement_id, number: g.number });
    const base = toCents(String(r.base_price));
    let price = best ? applyDiscount(base, best.pct) : base;
    let pick = best ? { pct: best.pct, agreement_id: best.agreement_id, number: best.number } : null;
    // Максимальная выгода без суммирования: спеццена побеждает, только если она ниже цены со скидкой.
    for (const sp of special.get(r.product_id) ?? []) {
      if (sp.price < price) {
        price = sp.price;
        pick = { pct: pctOf(base, sp.price), agreement_id: sp.agreement_id, number: sp.number };
      }
    }
    return {
      ...(r as unknown as CatalogItem),
      base_price: centsToString(base),
      pack_qty: r.pack_qty === null ? null : String(r.pack_qty),
      box_volume_m3: r.box_volume_m3 === null ? null : String(r.box_volume_m3),
      weight_gross: r.weight_gross === null ? null : String(r.weight_gross),
      weight_net: r.weight_net === null ? null : String(r.weight_net),
      discount_pct: pick?.pct ?? '0',
      agreement_id: pick?.agreement_id ?? null,
      agreement_number: pick?.number ?? null,
      price: centsToString(price),
    };
  });
}
