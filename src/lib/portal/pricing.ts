// Блок «Товары»: ассортимент, базовые цены завода (БЦЗ) и цены по каналам сбыта.
// Видят и меняют только сотрудники фабрики. Цены 1С не меняются: канал сверяется с типом цен 1С.
import type { Sql, Tx } from '../db';
import { fmtDate } from '../money';
import { findHeader, normName, readTableSheets, TableError, toDecimal, type Cell } from '../tabular';
import { PortalError } from './orders';
import { channelTermsFromForm, channelTermsShort, type ChannelTerms } from './terms';

type Actor = { user_id: string; tenant_id: string };

export { channelPrice, channelSums, parseItems, roundTo, type ChannelItem, type ChannelPrice, type ChannelSums } from '../pricing-calc';
import { channelPrice, channelSums, parseItems, type ChannelItem } from '../pricing-calc';

export type Channel = {
  id: string; code: string; name: string; items: ChannelItem[]; round_to: number;
  price_type_id: string | null; price_type_name: string | null; currency: string | null; sort: number; active: boolean;
  terms: ChannelTerms; // при каких условиях договора канал подбирается сам
};

// ───────── Чтение ─────────

export async function loadChannels(sql: Sql, tenantId: string, onlyActive = true): Promise<Channel[]> {
  const rows = await sql`
    select c.id, c.code, c.name, c.items, c.round_to, c.price_type_id, c.sort, c.active, c.terms, pt.name as price_type_name, pt.currency
    from price_channels c left join price_types pt on pt.id = c.price_type_id
    where c.tenant_id = ${tenantId} ${onlyActive ? sql`and c.active` : sql``}
    order by c.active desc, c.sort, c.code`;
  return rows.map((r) => ({
    id: r.id, code: r.code, name: r.name, items: parseItems(r.items), round_to: Number(r.round_to),
    price_type_id: r.price_type_id, price_type_name: r.price_type_name, currency: r.currency, sort: r.sort, active: r.active,
    terms: (r.terms ?? {}) as ChannelTerms,
  }));
}

export type MatrixRow = {
  id: string; name: string; unit: string; product_id: string | null; product_name: string | null; active: boolean;
  base: number | null; base_from: string | null; next_base: number | null; next_from: string | null;
  onec: Record<string, number | null>; // id канала → цена 1С по связанному типу цен на дату
};

/** Ассортимент с базовой ценой на дату (и ближайшим будущим изменением) и ценами 1С для связанных каналов. */
export async function loadMatrix(sql: Sql, tenantId: string, date: string, channels: Channel[], withInactive = false): Promise<MatrixRow[]> {
  const rows = await sql`
    select i.id, i.name, i.unit, i.product_id, i.active, p.name as product_name,
           b.price as base, b.valid_from as base_from, n.price as next_base, n.valid_from as next_from
    from price_items i
    left join products p on p.id = i.product_id
    left join lateral (select price, valid_from from base_prices where item_id = i.id and valid_from <= ${date}
                       order by valid_from desc limit 1) b on true
    left join lateral (select price, valid_from from base_prices where item_id = i.id and valid_from > ${date}
                       order by valid_from limit 1) n on true
    where i.tenant_id = ${tenantId} ${withInactive ? sql`` : sql`and i.active`}
    order by i.active desc, i.sort, i.name`;

  const linked = channels.filter((c) => c.price_type_id);
  const productIds = rows.map((r) => r.product_id).filter(Boolean) as string[];
  const onec = new Map<string, number>();
  if (linked.length && productIds.length) {
    const types = [...new Set(linked.map((c) => c.price_type_id!))];
    const prices = await sql`
      select distinct on (price_type_id, product_id) price_type_id, product_id, price
      from prices
      where tenant_id = ${tenantId} and price_type_id in ${sql(types)} and product_id in ${sql(productIds)} and valid_from <= ${date}
      order by price_type_id, product_id, valid_from desc`;
    for (const p of prices) onec.set(`${p.price_type_id}:${p.product_id}`, Number(p.price));
  }

  return rows.map((r) => ({
    id: r.id, name: r.name, unit: r.unit, product_id: r.product_id, product_name: r.product_name, active: r.active,
    base: r.base === null ? null : Number(r.base), base_from: r.base_from,
    next_base: r.next_base === null ? null : Number(r.next_base), next_from: r.next_from,
    onec: Object.fromEntries(linked.map((c) => [c.id, r.product_id ? onec.get(`${c.price_type_id}:${r.product_id}`) ?? null : null])),
  }));
}

// ───────── Изменение ─────────

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f-]{36}$/i;
const money = (n: number) => n.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

function dateOf(form: FormData): string {
  const d = String(form.get('valid_from') ?? '');
  if (!DATE_RE.test(d)) throw new PortalError('Укажите дату, с которой действуют цены');
  return d;
}

async function log(sql: Sql | Tx, user: Actor, kind: string, summary: string, opts: { item?: string | null; channel?: string | null; from?: string | null } = {}) {
  await sql`
    insert into pricing_log (tenant_id, kind, item_id, channel_id, summary, valid_from, actor)
    values (${user.tenant_id}, ${kind}, ${opts.item ?? null}, ${opts.channel ?? null}, ${summary}, ${opts.from ?? null}, ${user.user_id})`;
}

/** Товары 1С по нормализованному названию — для связи позиции прайса с номенклатурой. */
async function productIndex(sql: Sql, tenantId: string) {
  const products = await sql`select id, name from products where tenant_id = ${tenantId} and active`;
  return new Map(products.map((p) => [normName(p.name), p.id as string]));
}

export type PriceImport = { created: number; changed: number; same: number; matched: number; skipped: string[] };

/**
 * Загрузка прайс-листа: ищет на любом листе колонки «Наименование» и «Базовая цена» (БЦЗ), «Ед. изм.» — по желанию.
 * Новые названия добавляются в ассортимент, изменившиеся цены сохраняются с датой «Действует с».
 */
export async function importBasePrices(sql: Sql, user: Actor, form: FormData): Promise<PriceImport> {
  const validFrom = dateOf(form);
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) throw new PortalError('Выберите файл');
  let sheets;
  try { sheets = await readTableSheets(file); } catch (e) {
    if (e instanceof TableError) throw new PortalError(e.message);
    throw e;
  }
  const cols = {
    name: (h: string) => /наименован|номенклатур|^товар|продукц/.test(h),
    unit: (h: string) => /^ед|единиц/.test(h),
    base: (h: string) => /базов|бцз|^цена/.test(h),
  };
  let found: { grid: Cell[][]; row: number; idx: Partial<Record<'name' | 'unit' | 'base', number>> } | null = null;
  for (const g of sheets) {
    const h = findHeader(g, cols, ['name', 'base']);
    if (h) { found = { grid: g, ...h }; break; }
  }
  if (!found) throw new PortalError('Не нашёл заголовки: нужны колонки «Наименование» и «Базовая цена» (или «БЦЗ»)');
  const { grid, row: headRow, idx } = found;

  const parsed: { name: string; unit: string; price: string }[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  for (let r = headRow + 1; r < grid.length; r++) {
    const row = grid[r] ?? [];
    const name = String(row[idx.name!] ?? '').replace(/\s+/g, ' ').trim();
    const raw = row[idx.base!] ?? null;
    if (!name && raw === null) continue;
    if (!name) { skipped.push(`строка ${r + 1}: нет наименования`); continue; }
    const price = toDecimal(raw);
    if (price === null || Number(price) < 0) { skipped.push(`${name}: цена не число`); continue; }
    const key = normName(name);
    if (seen.has(key)) { skipped.push(`${name}: повтор`); continue; }
    seen.add(key);
    const unit = idx.unit !== undefined ? String(row[idx.unit] ?? '').trim() : '';
    parsed.push({ name, unit: unit || 'шт', price: String(Math.round(Number(price) * 100) / 100) });
  }
  if (!parsed.length) throw new PortalError(`Ни одна строка не загружена. ${skipped.slice(0, 5).join('; ')}`);

  const products = await productIndex(sql, user.tenant_id);
  const res: PriceImport = { created: 0, changed: 0, same: 0, matched: 0, skipped };
  // Пакетом, несколькими запросами: на Vercel у функции ограничено время, построчно 71 позиция не успевала.
  const rows = parsed.map((p, i) => {
    const key = normName(p.name);
    const productId = products.get(key) ?? null;
    if (productId) res.matched++;
    return { name: p.name, name_norm: key, unit: p.unit, product_id: productId, sort: (i + 1) * 10, price: p.price };
  });
  await sql.begin(async (tx) => {
    const items = await tx`
      insert into price_items (tenant_id, name, name_norm, unit, product_id, sort)
      select ${user.tenant_id}, v.name, v.name_norm, v.unit, v.product_id, v.sort
      from jsonb_to_recordset(${tx.json(rows)}) as v(name text, name_norm text, unit text, product_id uuid, sort int)
      on conflict (tenant_id, name_norm) do update set
        name = excluded.name, unit = excluded.unit, sort = excluded.sort, active = true,
        product_id = coalesce(excluded.product_id, price_items.product_id)
      returning id, name_norm, (xmax = 0) as inserted`;
    const byNorm = new Map(items.map((i) => [i.name_norm as string, i]));
    const current = await currentPrices(tx, items.map((i) => i.id as string), validFrom);
    const toSave: { item_id: string; price: string }[] = [];
    for (const r of rows) {
      const item = byNorm.get(r.name_norm);
      if (!item) continue;
      if (item.inserted) res.created++;
      const cur = current.get(item.id);
      if (cur !== undefined && Math.abs(cur - Number(r.price)) < 0.005) { res.same++; continue; }
      if (!item.inserted) res.changed++;
      toSave.push({ item_id: item.id, price: r.price });
    }
    await upsertBasePrices(tx, user, toSave, validFrom);
    await log(tx, user, 'import',
      `Загружен прайс-лист «${file.name}»: позиций ${parsed.length}, новых ${res.created}, изменено цен ${res.changed}, с ${fmtDate(validFrom)}`, { from: validFrom });
  });
  return res;
}

/** Действующая на дату базовая цена по каждой позиции — одним запросом. */
async function currentPrices(sql: Sql | Tx, ids: string[], date: string): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  const rows = await sql`
    select distinct on (item_id) item_id, price from base_prices
    where item_id in ${sql(ids)} and valid_from <= ${date}
    order by item_id, valid_from desc`;
  return new Map(rows.map((r) => [r.item_id as string, Number(r.price)]));
}

async function upsertBasePrices(sql: Sql | Tx, user: Actor, rows: { item_id: string; price: string }[], validFrom: string) {
  if (!rows.length) return;
  await sql`
    insert into base_prices (item_id, valid_from, price, set_by)
    select v.item_id, ${validFrom}::date, v.price, ${user.user_id}
    from jsonb_to_recordset(${sql.json(rows)}) as v(item_id uuid, price numeric)
    on conflict (item_id, valid_from) do update set price = excluded.price, set_by = excluded.set_by, set_at = now()`;
}

/** Правка базовых цен в таблице: сохраняются только изменившиеся, с датой «Действует с». */
export async function saveBasePrices(sql: Sql, user: Actor, form: FormData): Promise<number> {
  const validFrom = dateOf(form);
  const changes = new Map<string, string>();
  for (const [k, v] of form.entries()) {
    const m = k.match(/^base_([0-9a-f-]{36})$/i);
    if (!m || typeof v !== 'string' || v.trim() === '') continue;
    const price = toDecimal(v);
    if (price === null || Number(price) < 0) throw new PortalError(`Цена «${v}» — не число`);
    changes.set(m[1].toLowerCase(), String(Math.round(Number(price) * 100) / 100));
  }
  if (!changes.size) return 0;
  return sql.begin(async (tx) => {
    const items = await tx`select id, name from price_items where tenant_id = ${user.tenant_id} and id in ${tx([...changes.keys()])}`;
    const current = await currentPrices(tx, items.map((i) => i.id as string), validFrom);
    const toSave: { item_id: string; price: string }[] = [];
    const lines: { item: string; text: string }[] = [];
    for (const item of items) {
      const price = changes.get(item.id)!;
      const cur = current.get(item.id);
      if (cur !== undefined && Math.abs(cur - Number(price)) < 0.005) continue;
      toSave.push({ item_id: item.id, price });
      lines.push({ item: item.id, text: `${item.name}: БЦЗ ${cur !== undefined ? money(cur) : '—'} → ${money(Number(price))} ₸ с ${fmtDate(validFrom)}` });
    }
    await upsertBasePrices(tx, user, toSave, validFrom);
    if (lines.length) {
      await tx`
        insert into pricing_log (tenant_id, kind, item_id, summary, valid_from, actor)
        select ${user.tenant_id}, 'base_price', v.item, v.text, ${validFrom}::date, ${user.user_id}
        from jsonb_to_recordset(${tx.json(lines)}) as v(item uuid, text text)`;
    }
    return lines.length;
  });
}

export async function addPriceItem(sql: Sql, user: Actor, form: FormData) {
  const name = String(form.get('name') ?? '').replace(/\s+/g, ' ').trim();
  const unit = String(form.get('unit') ?? '').trim() || 'шт';
  const price = toDecimal(String(form.get('price') ?? ''));
  const validFrom = dateOf(form);
  if (!name) throw new PortalError('Укажите наименование');
  if (price === null || Number(price) < 0) throw new PortalError('Укажите базовую цену числом');
  const key = normName(name);
  const products = await productIndex(sql, user.tenant_id);
  await sql.begin(async (tx) => {
    const [dup] = await tx`select id, active from price_items where tenant_id = ${user.tenant_id} and name_norm = ${key}`;
    if (dup?.active) throw new PortalError('Такая позиция уже есть в ассортименте');
    const [{ max }] = await tx`select coalesce(max(sort), 0)::int as max from price_items where tenant_id = ${user.tenant_id}`;
    const [item] = await tx`
      insert into price_items (tenant_id, name, name_norm, unit, product_id, sort)
      values (${user.tenant_id}, ${name}, ${key}, ${unit}, ${products.get(key) ?? null}, ${max + 10})
      on conflict (tenant_id, name_norm) do update set active = true, unit = excluded.unit, name = excluded.name
      returning id`;
    await tx`
      insert into base_prices (item_id, valid_from, price, set_by) values (${item.id}, ${validFrom}, ${price}, ${user.user_id})
      on conflict (item_id, valid_from) do update set price = excluded.price, set_by = excluded.set_by, set_at = now()`;
    await log(tx, user, 'item', `Добавлена позиция «${name}», БЦЗ ${money(Number(price))} ₸ с ${fmtDate(validFrom)}`, { item: item.id, from: validFrom });
  });
}

export async function setItemActive(sql: Sql, user: Actor, id: string, active: boolean) {
  if (!UUID_RE.test(id)) throw new PortalError('Позиция не найдена');
  const [item] = await sql`
    update price_items set active = ${active} where id = ${id} and tenant_id = ${user.tenant_id} returning name`;
  if (!item) throw new PortalError('Позиция не найдена');
  await log(sql, user, 'item', `${active ? 'Возвращена в ассортимент' : 'Выведена из ассортимента'}: «${item.name}»`, { item: id });
}

/** Связь с номенклатурой 1С по названию для позиций, которые ещё не связаны. */
export async function rematchProducts(sql: Sql, user: Actor): Promise<number> {
  const products = await productIndex(sql, user.tenant_id);
  const items = await sql`select id, name_norm from price_items where tenant_id = ${user.tenant_id} and product_id is null`;
  const pairs = items.flatMap((i) => (products.has(i.name_norm) ? [{ id: i.id as string, product_id: products.get(i.name_norm)! }] : []));
  if (!pairs.length) return 0;
  await sql`
    update price_items p set product_id = v.product_id
    from jsonb_to_recordset(${sql.json(pairs)}) as v(id uuid, product_id uuid)
    where p.id = v.id and p.tenant_id = ${user.tenant_id}`;
  return pairs.length;
}

const MAX_ITEMS = 20;

/** Сохранение канала из формы: поля it_N_name, it_N_pct, it_N_kind, it_N_invoice (N = 0…count−1). */
export async function saveChannel(sql: Sql, user: Actor, form: FormData): Promise<string> {
  const id = String(form.get('id') ?? '');
  const code = String(form.get('code') ?? '').trim();
  const name = String(form.get('name') ?? '').replace(/\s+/g, ' ').trim();
  const roundTo = Number(String(form.get('round_to') ?? '0.01').replace(',', '.'));
  const priceTypeId = String(form.get('price_type_id') ?? '') || null;
  const sort = Number(form.get('sort') ?? 0) || 0;
  const terms = channelTermsFromForm(form);
  if (id && !UUID_RE.test(id)) throw new PortalError('Канал не найден');
  if (priceTypeId && !UUID_RE.test(priceTypeId)) throw new PortalError('Тип цен 1С не найден');
  if (!code || code.length > 12) throw new PortalError('Укажите короткий код канала, например «К8»');
  if (!name) throw new PortalError('Укажите название канала');
  if (![0.01, 1, 5, 10].includes(roundTo)) throw new PortalError('Неверное округление');

  const count = Math.min(Number(form.get('count') ?? 0) || 0, 100);
  const items: ChannelItem[] = [];
  for (let i = 0; i < count; i++) {
    const itName = String(form.get(`it_${i}_name`) ?? '').replace(/\s+/g, ' ').trim();
    const rawPct = String(form.get(`it_${i}_pct`) ?? '').replace(',', '.').trim();
    if (!itName && !rawPct) continue;
    const pct = Number(rawPct);
    if (!itName) throw new PortalError('У каждой статьи должно быть название');
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) throw new PortalError(`«${itName}»: процент от 0 до 100`);
    const kind = form.get(`it_${i}_kind`) === 'markup' ? 'markup' : 'share';
    items.push({ name: itName, pct: Math.round(pct * 100) / 100, kind, ...(kind === 'share' && form.get(`it_${i}_invoice`) ? { invoice: true } : {}) });
  }
  if (items.length > MAX_ITEMS) throw new PortalError(`Не больше ${MAX_ITEMS} статей в канале`);
  const s = channelSums(items);
  if (s.share >= 90) throw new PortalError(`Заложено ${money(s.share)}% от цены — должно быть меньше 90%`);

  if (priceTypeId) {
    const [pt] = await sql`select id from price_types where id = ${priceTypeId} and tenant_id = ${user.tenant_id}`;
    if (!pt) throw new PortalError('Тип цен 1С не найден');
  }

  const describe = (its: ChannelItem[], step: number) => {
    const p = channelPrice(100, its, step);
    return `надбавки ${money(channelSums(its).markup)}%, заложено ${money(channelSums(its).share)}% → из БЦЗ 100 ₸ прайс ${money(p.list)} ₸`;
  };

  return sql.begin(async (tx) => {
    const [dup] = await tx`select id from price_channels where tenant_id = ${user.tenant_id} and code = ${code} and id::text <> ${id || '-'}`;
    if (dup) throw new PortalError(`Канал с кодом «${code}» уже есть`);
    if (id) {
      const [old] = await tx`select items, round_to, terms from price_channels where id = ${id} and tenant_id = ${user.tenant_id}`;
      if (!old) throw new PortalError('Канал не найден');
      await tx`
        update price_channels set code = ${code}, name = ${name}, items = ${tx.json(items)}, round_to = ${roundTo},
          price_type_id = ${priceTypeId}, sort = ${sort}, terms = ${tx.json(terms as never)}, updated_at = now(), updated_by = ${user.user_id}
        where id = ${id}`;
      const termsBefore = channelTermsShort(old.terms), termsAfter = channelTermsShort(terms);
      if (termsBefore !== termsAfter) await log(tx, user, 'channel', `${code}: подбор по условиям договора — было «${termsBefore}», стало «${termsAfter}»`, { channel: id });
      const before = describe(parseItems(old.items), Number(old.round_to));
      const after = describe(items, roundTo);
      await log(tx, user, 'channel',
        before === after ? `${code} «${name}»: расчёт цены не изменился (название, порядок или тип цен 1С)` : `${code} «${name}»: было ${before}; стало ${after}`, { channel: id });
      return id;
    }
    const [row] = await tx`
      insert into price_channels (tenant_id, code, name, items, round_to, price_type_id, sort, terms, updated_by)
      values (${user.tenant_id}, ${code}, ${name}, ${tx.json(items)}, ${roundTo}, ${priceTypeId}, ${sort}, ${tx.json(terms as never)}, ${user.user_id})
      returning id`;
    await log(tx, user, 'channel', `Новый канал ${code} «${name}»: ${describe(items, roundTo)}`, { channel: row.id });
    return row.id as string;
  });
}

export async function setChannelActive(sql: Sql, user: Actor, id: string, active: boolean) {
  if (!UUID_RE.test(id)) throw new PortalError('Канал не найден');
  const [ch] = await sql`
    update price_channels set active = ${active}, updated_at = now(), updated_by = ${user.user_id}
    where id = ${id} and tenant_id = ${user.tenant_id} returning code, name`;
  if (!ch) throw new PortalError('Канал не найден');
  await log(sql, user, 'channel', `${active ? 'Канал включён' : 'Канал отключён'}: ${ch.code} «${ch.name}»`, { channel: id });
}

export async function recentPricingLog(sql: Sql, tenantId: string, limit = 30) {
  return sql`
    select l.created_at, l.kind, l.summary, p.full_name
    from pricing_log l left join profiles p on p.user_id = l.actor
    where l.tenant_id = ${tenantId}
    order by l.created_at desc, l.id desc limit ${limit}`;
}
