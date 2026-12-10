import type { Tx } from '../db';
import { ExchangeError } from './http';

type RefTable = 'counterparties' | 'contracts' | 'products' | 'price_types';

const notFound: Record<RefTable, [string, string]> = {
  counterparties: ['counterparty_not_found', 'Контрагент'],
  contracts: ['contract_not_found', 'Договор'],
  products: ['product_not_found', 'Номенклатура'],
  price_types: ['price_type_not_found', 'Тип цен'],
};

/** Находит id объекта портала по GUID из 1С или бросает понятную ошибку. */
export async function idByGuid(tx: Tx, table: RefTable, tenantId: string, guid: string): Promise<string> {
  const rows = await tx`select id from ${tx(table)} where tenant_id = ${tenantId} and guid_1c = ${guid}`;
  if (rows.length === 0) {
    const [code, label] = notFound[table];
    throw new ExchangeError(code, `${label} с GUID ${guid} не найден на портале. Сначала выгрузите его из 1С.`);
  }
  return rows[0].id as string;
}

export async function contractByGuid(tx: Tx, tenantId: string, guid: string) {
  const rows = await tx`
    select id, counterparty_id, currency from contracts
    where tenant_id = ${tenantId} and guid_1c = ${guid}`;
  if (rows.length === 0) {
    throw new ExchangeError('contract_not_found', `Договор с GUID ${guid} не найден на портале. Сначала выгрузите его из 1С.`);
  }
  return rows[0] as { id: string; counterparty_id: string; currency: string };
}
