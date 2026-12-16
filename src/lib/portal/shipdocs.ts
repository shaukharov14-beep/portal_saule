// Этап 4: отгрузочные документы из заказа — по шаблонам Диаса (экспортный комплект «Инвойс_4», «Упаковочный_лист_4»,
// «Спецификация_4», CMR, ТТН из 1С). Позиции, цены, покупатель и договор — из заказа и анкеты;
// данные рейса и номера документов менеджер вносит в заказе (order_shipping_docs.data).
// Печать и PDF — из браузера, как у спецификации заказа и договора.
import type { Sql } from '../db';
import { fmtDate, todayKz, toCents, centsToString } from '../money';
import { loadOrder } from './queries';
import { PortalError } from './orders';

type Actor = { user_id: string; tenant_id: string };

/** Порядок комплекта — как просил Диас. */
export const DOC_KINDS = [
  { key: 'invoice', label: 'Инвойс (счёт на оплату)' },
  { key: 'packing', label: 'Упаковочный лист' },
  { key: 'spec', label: 'Спецификация' },
  { key: 'cmr', label: 'CMR' },
  { key: 'ttn', label: 'ТТН' },
] as const;
export type DocKind = (typeof DOC_KINDS)[number]['key'];

export function parseKinds(v: string | string[] | undefined): DocKind[] {
  const asked = new Set((Array.isArray(v) ? v : (v ?? '').split(',')).map((s) => s.trim()));
  if (asked.has('all')) return DOC_KINDS.map((d) => d.key);
  return DOC_KINDS.map((d) => d.key).filter((k) => asked.has(k));
}

/** Клиент видит документы заказа сам, без запроса, с подтверждения менеджером. */
export const CLIENT_DOC_STATUSES = ['confirmed', 'invoiced', 'shipped', 'closed'];

/**
 * Какие документы доступны клиенту: инвойс (счёт на оплату), упаковочный лист и спецификация — сразу после
 * подтверждения; CMR и ТТН — когда менеджер внёс данные рейса или заказ отгружен (без машины они пустые).
 */
export function clientDocKinds(s: { order: Record<string, unknown>; d: { vehicle_plate: string; driver: string; cmr_number: string; ttn_number: string } }): DocKind[] {
  const status = String(s.order.status);
  if (!CLIENT_DOC_STATUSES.includes(status)) return [];
  const trip = Boolean(s.d.vehicle_plate || s.d.driver || s.d.cmr_number || s.d.ttn_number) || ['shipped', 'closed'].includes(status);
  return DOC_KINDS.map((d) => d.key).filter((k) => trip || (k !== 'cmr' && k !== 'ttn'));
}

// ---------- Реквизиты фабрики для документов ----------

/** Значения из присланных шаблонов — пока в настройках пусто. */
export const FACTORY_DOC_DEFAULTS = {
  legal_name: 'ТОО «Кондитерская фабрика Сауле»',
  bin: '171240008583',
  address: 'Республика Казахстан, г. Тараз, пр. Жамбыла, дом 3Б',
  postcode: '080003',
  email: 'kf_saule@mail.ru',
  loading_point: 'Республика Казахстан, Жамбылская область, г. Тараз, пр. Жамбыла, дом 3Б',
  from_city: 'г. Тараз, Казахстан',
  origin: 'Казахстан',
  hs_code: '1905319900',
  packaging: 'Гофратара (картон)',
  goods: 'Вафли, печенье в ассортименте',
  director: 'Джанабекова С.С.',
  director_position: 'Директор',
  release_by: '',
  bank_USD: 'ИИК KZ496010161000063131USD\nБИК HSBKKZKX\nЖамбылский ф/л, АО «Народный Банк Казахстана»\nБанк-корреспондент в долларах США: JPMorgan Chase Bank NA\nAccount № 387222281, USA, New York\nSWIFT/BIC: CHASUS33',
  bank_KZT: '',
  bank_RUB: '',
  bank_CNY: '',
};
export type FactoryDocs = typeof FACTORY_DOC_DEFAULTS;
export const FACTORY_DOC_FIELDS: { key: keyof FactoryDocs; label: string; rows?: number }[] = [
  { key: 'legal_name', label: 'Наименование в документах' },
  { key: 'bin', label: 'БИН' },
  { key: 'address', label: 'Адрес' },
  { key: 'postcode', label: 'Почтовый индекс' },
  { key: 'email', label: 'E-mail' },
  { key: 'loading_point', label: 'Пункт погрузки (ТТН, CMR)' },
  { key: 'from_city', label: 'Откуда («От:» в инвойсе)' },
  { key: 'origin', label: 'Страна происхождения' },
  { key: 'hs_code', label: 'Код ТН ВЭД по умолчанию' },
  { key: 'packaging', label: 'Упаковка товара' },
  { key: 'goods', label: 'Наименование груза (CMR)' },
  { key: 'director', label: 'Руководитель (подпись в документах)' },
  { key: 'director_position', label: 'Должность руководителя' },
  { key: 'release_by', label: 'Отпуск разрешил (ТТН)' },
  { key: 'bank_USD', label: 'Банковские реквизиты для USD', rows: 5 },
  { key: 'bank_KZT', label: 'Банковские реквизиты для KZT', rows: 4 },
  { key: 'bank_RUB', label: 'Банковские реквизиты для RUB', rows: 4 },
  { key: 'bank_CNY', label: 'Банковские реквизиты для CNY', rows: 4 },
];

export async function getFactoryDocs(sql: Sql, tenantId: string): Promise<{ saved: Partial<FactoryDocs>; merged: FactoryDocs; requisites: string | null }> {
  const [f] = await sql`select legal_name, requisites, director_name, director_position, docs from factory_profile where tenant_id = ${tenantId}`;
  const saved = (f?.docs ?? {}) as Partial<FactoryDocs>;
  const merged = { ...FACTORY_DOC_DEFAULTS } as FactoryDocs;
  // Из реквизитов договора — если в настройках документов пусто.
  if (f?.legal_name) merged.legal_name = f.legal_name;
  if (f?.director_name) merged.director = f.director_name;
  if (f?.director_position) merged.director_position = f.director_position;
  for (const [k, v] of Object.entries(saved)) if (typeof v === 'string' && v.trim()) (merged as Record<string, string>)[k] = v;
  return { saved, merged, requisites: f?.requisites ?? null };
}

export async function saveFactoryDocs(sql: Sql, user: Actor, form: FormData) {
  const docs: Record<string, string> = {};
  for (const f of FACTORY_DOC_FIELDS) {
    const v = String(form.get(f.key) ?? '').replace(/\r\n/g, '\n').trim().slice(0, f.rows ? 2000 : 300);
    if (v) docs[f.key] = v;
  }
  await sql`
    insert into factory_profile (tenant_id, docs, updated_by) values (${user.tenant_id}, ${sql.json(docs)}, ${user.user_id})
    on conflict (tenant_id) do update set docs = excluded.docs, updated_by = excluded.updated_by, updated_at = now()`;
}

// ---------- Данные рейса к заказу ----------

export const ORDER_DOC_FIELDS = [
  { group: 'Номера и даты', fields: [
    { key: 'doc_number', label: '№ инвойса, упаковочного листа и спецификации' },
    { key: 'doc_date', label: 'Дата документов', type: 'date' },
    { key: 'cmr_number', label: '№ CMR' },
    { key: 'ttn_number', label: '№ ТТН' },
  ] },
  { group: 'Транспорт', fields: [
    { key: 'vehicle_make', label: 'Автомобиль (марка)', placeholder: 'DAF XF95.430' },
    { key: 'vehicle_plate', label: 'Гос. номер машины', placeholder: '08KG557AWY' },
    { key: 'trailer_make', label: 'Прицеп (марка)', placeholder: 'GROENEWEGEN' },
    { key: 'trailer_plate', label: 'Гос. номер прицепа' },
    { key: 'driver', label: 'Водитель (ФИО)' },
    { key: 'carrier', label: 'Перевозчик (наименование, адрес, страна)' },
    { key: 'seal', label: 'Пломба №' },
  ] },
  { group: 'Маршрут и условия', fields: [
    { key: 'route_from', label: 'Откуда' },
    { key: 'route_to', label: 'Куда' },
    { key: 'unload_place', label: 'Место разгрузки (адрес)' },
    { key: 'unload_country', label: 'Страна разгрузки' },
    { key: 'consignee', label: 'Грузополучатель (ТТН, CMR)' },
    { key: 'payer', label: 'Заказчик (плательщик) — ТТН' },
    { key: 'incoterms', label: 'Условия поставки', placeholder: 'DAP — г. Ташкент, Узбекистан' },
    { key: 'delivery_term', label: 'Срок поставки' },
    { key: 'payment_terms', label: 'Срок оплаты' },
    { key: 'other_terms', label: 'Иные условия' },
  ] },
  { group: 'Груз', fields: [
    { key: 'hs_code', label: 'Код ТН ВЭД' },
    { key: 'origin', label: 'Страна происхождения' },
    { key: 'goods', label: 'Наименование груза (CMR)' },
    { key: 'pack_kind', label: 'Вид упаковки', placeholder: 'гофра коробка' },
    { key: 'vat_rate', label: 'Ставка НДС, %' },
    { key: 'places', label: 'Мест (если не по расчёту)' },
    { key: 'gross_kg', label: 'Брутто, кг (если не по расчёту)' },
    { key: 'volume_m3', label: 'Объём, м³ (если не по расчёту)' },
    { key: 'attached', label: 'Прилагаемые документы (CMR, по строке)', rows: 3 },
  ] },
] as const;
type FieldKey = (typeof ORDER_DOC_FIELDS)[number]['fields'][number]['key'];
export type OrderDocData = Record<FieldKey, string>;
const ALL_KEYS = ORDER_DOC_FIELDS.flatMap((g) => g.fields.map((f) => f.key)) as FieldKey[];

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d ?? '')).slice(0, 10);
const n = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));

/** Ставка НДС по правилам Диаса: экспорт (валюта ≠ KZT) — 0%, 2025 — 12%, с 2026 — 16%. */
function defaultVat(currency: string, date: string) {
  if (currency !== 'KZT') return '0';
  return date < '2026-01-01' ? '12' : '16';
}

/** Сумма НДС «в том числе»: total × rate / (100 + rate), в сотых. */
export function vatIncluded(total: string, rate: string): string {
  const r = toCents(rate.replace(',', '.'));
  if (r <= 0n) return '0.00';
  const t = toCents(total);
  const num = t * r;
  const den = 10000n + r;
  const q = num / den;
  return centsToString((num % den) * 2n >= den ? q + 1n : q);
}

export async function loadShipDocs(sql: Sql, tenantId: string, number: string) {
  const data = await loadOrder(sql, tenantId, number);
  if (!data) return null;
  const o = data.order;
  const [[buyer], [contract], [saved], factory, [seq]] = await Promise.all([
    sql`select * from counterparty_profiles where counterparty_id = ${o.counterparty_id}`,
    sql`select number, contract_date, incoterms, delivery_point, payment_delay_days, currency from contracts where id = ${o.contract_id}`,
    sql`select data, updated_at from order_shipping_docs where order_id = ${o.id}`,
    getFactoryDocs(sql, tenantId),
    // Порядковый номер заказа в договоре — номер инвойса/спецификации по умолчанию («Спецификация 4 к договору …»).
    sql`select count(*)::int as n from orders where contract_id = ${o.contract_id}
        and status not in ('draft', 'rejected', 'cancelled') and (order_date, created_at) <= (${o.order_date}, ${o.created_at})`,
  ]);
  const f = factory.merged;
  const buyerName = buyer?.legal_name || o.counterparty_name;
  const buyerAddr = buyer?.legal_address || '';
  const unloadAddr = buyer?.actual_address || buyer?.legal_address || contract?.delivery_point || '';
  const delay = Number(contract?.payment_delay_days ?? 0);
  const docDate = iso(o.ready_date) || todayKz();
  const docNo = String(seq?.n || 1);

  const defaults: OrderDocData = {
    doc_number: docNo,
    doc_date: docDate,
    cmr_number: '',
    ttn_number: '',
    vehicle_make: '', vehicle_plate: '', trailer_make: '', trailer_plate: '', driver: '', carrier: '', seal: '',
    route_from: f.from_city,
    route_to: contract?.delivery_point || '',
    unload_place: unloadAddr,
    unload_country: '',
    consignee: [buyerName, unloadAddr].filter(Boolean).join(', '),
    payer: [buyerName, buyerAddr, buyer?.bank_account && `р/с ${buyer.bank_account}`, buyer?.bank_name && `в банке ${buyer.bank_name}`].filter(Boolean).join(', '),
    incoterms: contract?.delivery_point && !String(contract?.incoterms ?? '').includes(contract.delivery_point)
      ? [contract?.incoterms, contract.delivery_point].filter(Boolean).join(' — ') : (contract?.incoterms ?? ''),
    delivery_term: '',
    payment_terms: delay > 0 ? `с отсрочкой в ${delay} календарных дней с даты отгрузки товара` : '100% предоплата',
    other_terms: '',
    hs_code: f.hs_code,
    origin: f.origin,
    goods: f.goods,
    pack_kind: 'гофра коробка',
    vat_rate: defaultVat(o.currency, iso(o.order_date)),
    places: '', gross_kg: '', volume_m3: '',
    attached: '',
  };
  const stored = (saved?.data ?? {}) as Partial<OrderDocData>;
  const d = { ...defaults } as OrderDocData;
  for (const k of ALL_KEYS) if (typeof stored[k] === 'string' && stored[k]!.trim()) d[k] = stored[k]!;
  // Прилагаемые документы CMR — по номеру и дате, которые уже выбраны.
  const dt = fmtDate(d.doc_date);
  defaults.attached = [`Инвойс №${d.doc_number} от ${dt}`, `Спецификация №${d.doc_number} от ${dt}`, `СНТ от ${dt}`, `ЭСФ от ${dt}`].join('\n');
  if (!d.attached) d.attached = defaults.attached;

  // Строки: нетто, брутто, места, объём. Для весового товара (кг) нетто = количество.
  const missing = { gross: 0, places: 0, volume: 0 };
  const lines = data.lines.map((l) => {
    const qty = Number(l.qty);
    const isKg = /^кг$/i.test(String(l.unit).trim());
    const netU = n(l.weight_net) ?? (isKg ? 1 : n(l.weight_gross));
    const grossU = n(l.weight_gross) ?? netU;
    const pack = n(l.pack_qty);
    const places = pack && pack > 0 ? Math.ceil(qty / pack - 1e-9) : null;
    const vol = places !== null && n(l.box_volume_m3) ? places * n(l.box_volume_m3)! : null;
    if (grossU === null) missing.gross++;
    if (places === null) missing.places++;
    if (vol === null) missing.volume++;
    return {
      id: l.id as string, line_no: l.line_no as number, sku: (l.sku as string | null) ?? '', name: l.name as string, unit: l.unit as string,
      qty: String(l.qty), price: String(l.price), amount: String(l.amount),
      net: netU !== null ? qty * netU : null, gross: grossU !== null ? qty * grossU : null, places, volume: vol,
    };
  });
  const sum = (k: 'net' | 'gross' | 'volume' | 'places') => lines.reduce((s, l) => s + (l[k] ?? 0), 0);
  const override = (v: string) => (v.trim() ? Number(v.replace(/\s/g, '').replace(',', '.')) : null);
  const totals = {
    qty: lines.reduce((s, l) => s + Number(l.qty), 0),
    net: sum('net'),
    gross: override(d.gross_kg) ?? sum('gross'),
    places: override(d.places) ?? sum('places'),
    volume: override(d.volume_m3) ?? sum('volume'),
    amount: String(o.total),
    vat: vatIncluded(String(o.total), d.vat_rate || '0'),
  };
  const factoryBank = (f as Record<string, string>)[`bank_${o.currency}`] || factory.requisites || '';

  return {
    order: o, contract, buyer, buyerName, factory: f, factoryBank, d, defaults, saved: stored, savedAt: saved?.updated_at ?? null,
    lines, totals, missing,
  };
}
export type ShipDocs = NonNullable<Awaited<ReturnType<typeof loadShipDocs>>>;

/** Сохранить данные рейса. Значение, равное расчётному по умолчанию, не хранится — так оно следует за заказом. */
export async function saveShipDocs(sql: Sql, user: Actor, number: string, form: FormData) {
  const s = await loadShipDocs(sql, user.tenant_id, number);
  if (!s) throw new PortalError('Заказ не найден');
  const data: Record<string, string> = {};
  for (const g of ORDER_DOC_FIELDS) {
    for (const f of g.fields) {
      const v = String(form.get(f.key) ?? '').replace(/\r\n/g, '\n').trim().slice(0, 'rows' in f ? 1000 : 300);
      if (!v || v === s.defaults[f.key]) continue;
      if (f.key === 'doc_date' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new PortalError('Дата документов — в формате ДД.ММ.ГГГГ');
      if (['vat_rate', 'places', 'gross_kg', 'volume_m3'].includes(f.key) && !/^\d{1,9}([.,]\d{1,3})?$/.test(v.replace(/\s/g, ''))) {
        throw new PortalError(`«${f.label}» — число`);
      }
      data[f.key] = v;
    }
  }
  await sql`
    insert into order_shipping_docs (order_id, tenant_id, data, updated_by)
    values (${s.order.id}, ${user.tenant_id}, ${sql.json(data)}, ${user.user_id})
    on conflict (order_id) do update set data = excluded.data, updated_by = excluded.updated_by, updated_at = now()`;
}
