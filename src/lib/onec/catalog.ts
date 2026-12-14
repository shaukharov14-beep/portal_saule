import { z } from 'zod';
import type { Tx } from '../db';
import { currency, guid, isoDate, money, optText } from './http';
import { idByGuid } from './resolve';
import { reportGuid } from '../tabular';

/**
 * Контрагент или товар, созданный из отчёта 1С до обмена (guid «report:<наименование>»), получает настоящий
 * GUID при первой выгрузке из 1С с тем же наименованием — история продаж остаётся при нём.
 */
async function adoptReportRow(tx: Tx, table: 'counterparties' | 'products', tenantId: string, guid: string, name: string) {
  await tx`
    update ${tx(table)} set guid_1c = ${guid}
    where tenant_id = ${tenantId} and guid_1c = ${reportGuid(name)}
      ${table === 'counterparties' ? tx`and not deleted` : tx``}
      and not exists (select 1 from ${tx(table)} x where x.tenant_id = ${tenantId} and x.guid_1c = ${guid})`;
}

// ───────── Контрагенты ─────────

export const counterpartySchema = z.object({
  guid,
  name: z.string().trim().min(1).max(300),
  bin: z.string().trim().max(20).nullish(),
  country: z.string().trim().max(100).nullish(),
  manager_guid: guid.nullish(),
  deleted: z.boolean().default(false),
});
export type CounterpartyIn = z.infer<typeof counterpartySchema>;

export async function upsertCounterparty(tx: Tx, tenantId: string, c: CounterpartyIn) {
  await adoptReportRow(tx, 'counterparties', tenantId, c.guid, c.name);
  // Клиент, заведённый на портале, мог попасть в 1С без ответа «created» (завели вручную или ответ потерялся):
  // если GUID ещё не известен, а БИН совпадает ровно с одним клиентом портала без GUID — связываем, а не дублируем.
  const bin = c.bin?.replace(/\D/g, '') || null;
  if (bin) {
    const [known] = await tx`select 1 from counterparties where tenant_id = ${tenantId} and guid_1c = ${c.guid}`;
    if (!known) {
      const match = await tx`
        select cp.id from counterparties cp left join counterparty_profiles p on p.counterparty_id = cp.id
        where cp.tenant_id = ${tenantId} and cp.guid_1c is null and cp.client_since is not null and not cp.deleted
          and regexp_replace(coalesce(nullif(p.bin, ''), cp.bin, ''), '\\D', '', 'g') = ${bin}`;
      if (match.length === 1) {
        await tx`update counterparties set guid_1c = ${c.guid}, onec_error = null where id = ${match[0].id}`;
      }
    }
  }
  await tx`
    insert into counterparties (tenant_id, guid_1c, name, bin, country, manager_guid_1c, deleted, source, client_since)
    values (${tenantId}, ${c.guid}, ${c.name}, ${c.bin ?? null}, ${c.country ?? null},
            ${c.manager_guid ?? null}, ${c.deleted}, '1c', now())
    on conflict (tenant_id, guid_1c) do update set
      name = excluded.name, bin = excluded.bin, country = excluded.country,
      manager_guid_1c = excluded.manager_guid_1c, deleted = excluded.deleted, updated_at = now()`;
}

// ───────── Типы цен ─────────

export const priceTypeSchema = z.object({
  guid,
  name: z.string().trim().min(1).max(200),
  currency,
});
export type PriceTypeIn = z.infer<typeof priceTypeSchema>;

export async function upsertPriceType(tx: Tx, tenantId: string, p: PriceTypeIn) {
  await tx`
    insert into price_types (tenant_id, guid_1c, name, currency)
    values (${tenantId}, ${p.guid}, ${p.name}, ${p.currency})
    on conflict (tenant_id, guid_1c) do update set
      name = excluded.name, currency = excluded.currency, updated_at = now()`;
}

// ───────── Договоры ─────────

export const contractSchema = z.object({
  guid,
  counterparty_guid: guid,
  number: z.string().trim().min(1).max(100),
  date: isoDate.nullish(),
  currency,
  price_type_guid: guid.nullish(),
  payment_delay_days: z.number().int().min(0).max(3650).default(0),
  credit_limit: money.min(0).nullish(),
  active: z.boolean().default(true),
  incoterms: optText,
  delivery_point: optText,
});
export type ContractIn = z.infer<typeof contractSchema>;

export async function upsertContract(tx: Tx, tenantId: string, c: ContractIn) {
  const counterpartyId = await idByGuid(tx, 'counterparties', tenantId, c.counterparty_guid);
  const priceTypeId = c.price_type_guid ? await idByGuid(tx, 'price_types', tenantId, c.price_type_guid) : null;
  await tx`
    insert into contracts (tenant_id, guid_1c, counterparty_id, number, contract_date, currency, price_type_id,
                           payment_delay_days, credit_limit, active, incoterms, delivery_point)
    values (${tenantId}, ${c.guid}, ${counterpartyId}, ${c.number}, ${c.date ?? null}, ${c.currency}, ${priceTypeId},
            ${c.payment_delay_days}, ${c.credit_limit ?? null}, ${c.active}, ${c.incoterms ?? null},
            ${c.delivery_point ?? null})
    on conflict (tenant_id, guid_1c) do update set
      counterparty_id = excluded.counterparty_id, number = excluded.number, contract_date = excluded.contract_date,
      currency = excluded.currency, price_type_id = excluded.price_type_id,
      payment_delay_days = excluded.payment_delay_days, credit_limit = excluded.credit_limit,
      active = excluded.active, incoterms = excluded.incoterms, delivery_point = excluded.delivery_point,
      updated_at = now()`;
}

// ───────── Номенклатура ─────────

export const productSchema = z.object({
  guid,
  sku: z.string().trim().max(100).nullish(),
  name: z.string().trim().min(1).max(300),
  group_guid: guid.nullish(),
  group_name: z.string().trim().max(200).nullish(),
  unit: z.string().trim().min(1).max(20).default('шт'),
  pack_qty: z.number().positive().nullish(),
  weight_net: z.number().min(0).nullish(),
  weight_gross: z.number().min(0).nullish(),
  barcode: z.string().trim().max(50).nullish(),
  vat_rate: z.number().min(0).max(100).nullish(),
  active: z.boolean().default(true),
});
export type ProductIn = z.infer<typeof productSchema>;

export async function upsertProduct(tx: Tx, tenantId: string, p: ProductIn) {
  await adoptReportRow(tx, 'products', tenantId, p.guid, p.name);
  await tx`
    insert into products (tenant_id, guid_1c, sku, name, group_guid_1c, group_name, unit, pack_qty,
                          weight_net, weight_gross, barcode, vat_rate, active)
    values (${tenantId}, ${p.guid}, ${p.sku ?? null}, ${p.name}, ${p.group_guid ?? null}, ${p.group_name ?? null},
            ${p.unit}, ${p.pack_qty ?? null}, ${p.weight_net ?? null}, ${p.weight_gross ?? null},
            ${p.barcode ?? null}, ${p.vat_rate ?? null}, ${p.active})
    on conflict (tenant_id, guid_1c) do update set
      sku = excluded.sku, name = excluded.name, group_guid_1c = excluded.group_guid_1c,
      group_name = excluded.group_name, unit = excluded.unit, pack_qty = excluded.pack_qty,
      weight_net = excluded.weight_net, weight_gross = excluded.weight_gross, barcode = excluded.barcode,
      vat_rate = excluded.vat_rate, active = excluded.active, updated_at = now()`;
}

// ───────── Цены ─────────

export const priceSchema = z.object({
  price_type_guid: guid,
  product_guid: guid,
  price: money.min(0),
  valid_from: isoDate,
});
export type PriceIn = z.infer<typeof priceSchema>;
export const priceKey = (p: PriceIn) => `${p.price_type_guid}:${p.product_guid}:${p.valid_from}`;

export async function upsertPrice(tx: Tx, tenantId: string, p: PriceIn) {
  const priceTypeId = await idByGuid(tx, 'price_types', tenantId, p.price_type_guid);
  const productId = await idByGuid(tx, 'products', tenantId, p.product_guid);
  await tx`
    insert into prices (tenant_id, price_type_id, product_id, price, valid_from)
    values (${tenantId}, ${priceTypeId}, ${productId}, ${p.price}, ${p.valid_from})
    on conflict (tenant_id, price_type_id, product_id, valid_from) do update set price = excluded.price`;
}

// ───────── Курсы валют ─────────

export const rateSchema = z.object({
  currency,
  date: isoDate,
  rate: z.number().positive(),
  multiplier: z.number().int().positive().default(1),
});
export type RateIn = z.infer<typeof rateSchema>;
export const rateKey = (r: RateIn) => `${r.currency}:${r.date}`;

export async function upsertRate(tx: Tx, tenantId: string, r: RateIn) {
  await tx`
    insert into currency_rates (tenant_id, currency, rate_date, rate, multiplier)
    values (${tenantId}, ${r.currency}, ${r.date}, ${r.rate}, ${r.multiplier})
    on conflict (tenant_id, currency, rate_date) do update set
      rate = excluded.rate, multiplier = excluded.multiplier`;
}
