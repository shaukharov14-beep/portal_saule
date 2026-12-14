// Загрузка «Отчёта о реализации товаров» из 1С (период «Месяц» → контрагент → номенклатура) в историю продаж
// по ассортименту, и справочные действия над контрагентами из отчёта (исключить, объединить).
//
// Правила (согласованы с коммерческим директором):
// • Берутся только позиции с коэффициентом пересчёта в кг: без коэффициента — товары другой группы
//   (сырьё, аренда, выпечка магазина и т. п.).
// • Вес единицы — из наименования («405 гр» → 0,405 кг, «6шт х 500гр» → 0,5 кг): у коэффициента 1С
//   два знака после запятой. Если веса в наименовании нет — коэффициент («2,2 кг / кор» с коэффициентом 1 —
//   товар продаётся на кг).
// • Количество и сумма — с учётом возвратов. Сумма в отчёте — с НДС; без НДС: экспорт 0%, 2025 год 12%, с 2026 — 16%.
// • Контрагенты с отметкой «не учитывать в анализе» пропускаются; другие наименования того же клиента
//   (ТОО → ИП) идут на основного контрагента.
// • Отчёт заменяет загруженные ранее строки за те месяцы, которые в нём есть.
import type { Sql } from '../db';
import { normName, readGroupedTable, REPORT_GUID_PREFIX, reportGuid, TableError, toMonth, type Cell } from '../tabular';
import { PortalError } from './orders';

type Actor = { user_id: string; tenant_id: string };

export { REPORT_GUID_PREFIX, reportGuid };

const text = (c: Cell | undefined) => (c === null || c === undefined ? '' : String(c).trim());
const numOr0 = (c: Cell | undefined) => (typeof c === 'number' ? c : c ? Number(String(c).replace(/\s/g, '').replace(',', '.')) || 0 : 0);
const r2 = (x: number) => (Math.round(x * 100) / 100).toFixed(2);
const r3 = (x: number) => (Math.round(x * 1000) / 1000).toFixed(3);

/** Вес единицы, кг: из наименования, иначе коэффициент 1С. null — веса нет. */
export function unitWeight(name: string, coef: number | null): number | null {
  const s = name.toLowerCase().replace(/ё/g, 'е');
  // «6шт х 500гр», «12шт х 250гр» — вес штуки, а не коробки.
  const each = s.match(/\d+\s*шт\.?\s*[хx×*]\s*(\d+(?:[.,]\d+)?)\s*(гр|г)(?![а-я])/);
  const grams = each ?? s.match(/(\d+(?:[.,]\d+)?)\s*(гр|г)(?![а-я])/);
  if (grams) {
    const g = Number(grams[1].replace(',', '.'));
    if (g > 0 && g < 100000) return Math.round(g) / 1000;
  }
  return coef !== null && coef > 0 ? coef : null;
}

/** Группа товара для отчётов — по первому слову наименования (без префикса «П-КФС»). */
export function productCategory(name: string): string {
  const s = name.replace(/^\s*(НЕ ИСПОЛЬЗОВАТЬ\s+)?П-КФС\s+/i, '').trim();
  const w = (s.match(/[А-Яа-яЁёA-Za-z]+/)?.[0] ?? '').toLowerCase();
  const known: Record<string, string> = {
    вафли: 'Вафли', вафельные: 'Вафли', печенье: 'Печенье', пряники: 'Пряники', тесто: 'Тесто', торт: 'Торты',
    безе: 'Безе', топленое: 'Печенье', топлёное: 'Печенье',
  };
  return known[w] ?? (w ? w[0].toUpperCase() + w.slice(1) : 'Прочее');
}

const vatRate = (month: string, channel: string | null) => (channel && /экспорт/i.test(channel) ? 0 : month < '2026-01-01' ? 12 : 16);

export type ReportResult = {
  months: string[];
  lines: number;
  kg: number;
  amount: number;
  newCounterparties: string[];
  newProducts: number;
  excluded: { name: string; amount: number }[];
  /** Позиции без коэффициента: не загружены. */
  noCoef: { name: string; amount: number }[];
};

type Parsed = {
  month: string; channel: string | null; cp: string; product: string; coef: number | null;
  qty: number; amount: number;
};

/** Разбор отчёта: строки-листья иерархии «месяц → … → контрагент → номенклатура». */
export function parseSalesReport(grid: Cell[][], levels: number[]) {
  // Колонки — по заголовкам в первых 15 строках.
  let qtyCol = -1, qtyRetCol = -1, sumCol = -1, sumRetCol = -1, coefCol = -1, headEnd = -1;
  for (let r = 0; r < Math.min(grid.length, 15); r++) {
    (grid[r] ?? []).forEach((c, i) => {
      const h = normName(text(c));
      if (!h) return;
      if (/^количество реализации/.test(h)) { if (/возврат/.test(h)) qtyRetCol = i; else qtyCol = i; headEnd = r; }
      if (/^сумма реализации/.test(h)) { if (/возврат/.test(h)) sumRetCol = i; else sumCol = i; headEnd = r; }
      if (/коэффициент/.test(h)) { coefCol = i; headEnd = Math.max(headEnd, r); }
    });
  }
  const qc = qtyRetCol >= 0 ? qtyRetCol : qtyCol;
  const sc = sumRetCol >= 0 ? sumRetCol : sumCol;
  if (qc < 0 || sc < 0) {
    throw new PortalError('Не нашёл колонки «Количество реализации» и «Сумма реализации». Нужен «Отчёт о реализации товаров» из 1С.');
  }
  if (coefCol < 0) throw new PortalError('В отчёте нет колонки «Коэффициент пересчёта в кг»: добавьте её в настройках отчёта 1С.');
  if (!levels.some((l) => l > 0)) {
    throw new PortalError('В файле нет группировок строк: сохраните отчёт из 1С как есть (группировки «Период месяц → Контрагент → Номенклатура»).');
  }

  const out: Parsed[] = [];
  const noCoef = new Map<string, number>();
  const stack: string[] = [];
  let month: string | null = null;
  for (let r = headEnd + 1; r < grid.length; r++) {
    const row = grid[r] ?? [];
    const name = text(row[0]);
    if (!name) continue;
    const L = levels[r] ?? 0;
    if (L === 0) {
      if (/^итог/i.test(name)) { month = null; continue; }
      month = toMonth(name);
      if (!month) throw new PortalError(`Строка ${r + 1}: «${name}» — не месяц. Первая группировка отчёта должна быть «Период месяц».`);
      stack.length = 0;
      stack[0] = name;
      continue;
    }
    stack[L] = name;
    stack.length = L + 1;
    let next = r + 1;
    while (next < grid.length && !text(grid[next]?.[0])) next++;
    const leaf = next >= grid.length || (levels[next] ?? 0) <= L;
    if (!leaf || L < 2 || !month) continue;
    const coefCell = row[coefCol];
    const coef = coefCell === null || coefCell === undefined || text(coefCell) === '' ? null : numOr0(coefCell);
    const amount = numOr0(row[sc]);
    if (coef === null) { noCoef.set(name, (noCoef.get(name) ?? 0) + amount); continue; }
    out.push({
      month, channel: L >= 3 ? stack[L - 2] ?? null : null, cp: stack[L - 1], product: name, coef,
      qty: numOr0(row[qc]), amount,
    });
  }
  return { lines: out, noCoef };
}

export async function importSalesReport(sql: Sql, user: Actor, form: FormData): Promise<ReportResult> {
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) throw new PortalError('Выберите файл отчёта');
  let parsed;
  try {
    const t = await readGroupedTable(file);
    parsed = parseSalesReport(t.grid, t.levels);
  } catch (e) {
    if (e instanceof TableError) throw new PortalError(e.message);
    throw e;
  }
  const { lines, noCoef } = parsed;
  if (!lines.length) throw new PortalError('В отчёте нет строк с товарами, у которых есть коэффициент пересчёта в кг');
  const tenant = user.tenant_id;

  // Контрагенты: по псевдониму, затем по наименованию (без учёта кавычек и регистра).
  const cps = await sql`select id, name, guid_1c, channel, sales_excluded, deleted from counterparties where tenant_id = ${tenant}`;
  const aliases = await sql`select name_norm, counterparty_id from counterparty_aliases where tenant_id = ${tenant}`;
  type Cp = { id: string; name: string; channel: string | null; excluded: boolean };
  const byId = new Map<string, Cp>(cps.map((c) => [c.id as string, { id: c.id, name: c.name, channel: c.channel, excluded: c.sales_excluded }]));
  const cpByName = new Map<string, Cp>();
  // Действующие важнее удалённых при совпадении наименований.
  for (const c of [...cps].sort((a, b) => Number(b.deleted) - Number(a.deleted))) cpByName.set(normName(c.name), byId.get(c.id)!);
  for (const a of aliases) { const c = byId.get(a.counterparty_id); if (c) cpByName.set(a.name_norm, c); }

  const prods = await sql`select id, name from products where tenant_id = ${tenant}`;
  const prodByName = new Map<string, string>(prods.map((p) => [normName(p.name), p.id as string]));

  const newCps = new Map<string, { name: string; channel: string | null }>();
  const newProds = new Map<string, { name: string; coef: number | null }>();
  for (const l of lines) {
    const k = normName(l.cp);
    if (!cpByName.has(k) && !newCps.has(k)) newCps.set(k, { name: l.cp, channel: l.channel });
    const pk = normName(l.product);
    if (!prodByName.has(pk) && !newProds.has(pk)) newProds.set(pk, { name: l.product, coef: l.coef });
  }

  const months = [...new Set(lines.map((l) => l.month))].sort();
  const excluded = new Map<string, number>();
  let kgTotal = 0, amountTotal = 0;

  const saved = await sql.begin(async (tx) => {
    if (newCps.size) {
      const rows = [...newCps.values()].map((c) => ({ tenant_id: tenant, guid_1c: reportGuid(c.name), name: c.name, channel: c.channel }));
      for (let i = 0; i < rows.length; i += 500) {
        const created = await tx`
          insert into counterparties ${tx(rows.slice(i, i + 500), 'tenant_id', 'guid_1c', 'name', 'channel')}
          on conflict (tenant_id, guid_1c) do update set name = excluded.name, channel = coalesce(counterparties.channel, excluded.channel)
          returning id, name, channel, sales_excluded`;
        for (const c of created) cpByName.set(normName(c.name), { id: c.id, name: c.name, channel: c.channel, excluded: c.sales_excluded });
      }
    }
    // Канал из отчёта — для контрагентов, у которых он ещё не указан.
    const channelFill = new Map<string, string>();
    for (const l of lines) {
      const c = cpByName.get(normName(l.cp))!;
      if (!c.channel && l.channel && !channelFill.has(c.id)) channelFill.set(c.id, l.channel);
    }
    for (const [id, ch] of channelFill) await tx`update counterparties set channel = ${ch} where id = ${id} and channel is null`;

    if (newProds.size) {
      const rows = [...newProds.values()].map((p) => {
        const w = unitWeight(p.name, p.coef);
        const perKg = p.coef === 1 && w === 1 && !/\d\s*(гр|г)(?![а-я])/i.test(p.name);
        return {
          tenant_id: tenant, guid_1c: reportGuid(p.name), name: p.name, group_name: productCategory(p.name),
          unit: perKg ? 'кг' : 'шт', weight_net: w === null ? null : String(w),
        };
      });
      for (let i = 0; i < rows.length; i += 500) {
        const created = await tx`
          insert into products ${tx(rows.slice(i, i + 500), 'tenant_id', 'guid_1c', 'name', 'group_name', 'unit', 'weight_net')}
          on conflict (tenant_id, guid_1c) do update set name = excluded.name
          returning id, name`;
        for (const p of created) prodByName.set(normName(p.name), p.id);
      }
    }

    // Складываем строки одного контрагента, товара и месяца (контрагент мог оказаться в двух группах).
    type Agg = { cp: string; product: string; month: string; qty: number; kg: number; amount: number; net: number };
    const agg = new Map<string, Agg>();
    for (const l of lines) {
      const c = cpByName.get(normName(l.cp))!;
      if (c.excluded) { excluded.set(c.name, (excluded.get(c.name) ?? 0) + l.amount); continue; }
      const product = prodByName.get(normName(l.product))!;
      const w = unitWeight(l.product, l.coef) ?? 0;
      const channel = c.channel ?? l.channel;
      const key = `${c.id}|${product}|${l.month}`;
      let a = agg.get(key);
      if (!a) agg.set(key, (a = { cp: c.id, product, month: l.month, qty: 0, kg: 0, amount: 0, net: 0 }));
      a.qty += l.qty; a.kg += l.qty * w; a.amount += l.amount;
      a.net += l.amount / (1 + vatRate(l.month, channel) / 100);
    }

    await tx`delete from sales_lines where tenant_id = ${tenant} and month = any(${months}::date[])`;
    const rows = [...agg.values()].map((a) => {
      kgTotal += a.kg; amountTotal += a.amount;
      return {
        tenant_id: tenant, counterparty_id: a.cp, product_id: a.product, month: a.month,
        qty: r3(a.qty), weight_kg: r3(a.kg), amount: r2(a.amount), amount_net: r2(a.net), uploaded_by: user.user_id,
      };
    });
    for (let i = 0; i < rows.length; i += 1000) {
      await tx`insert into sales_lines ${tx(rows.slice(i, i + 1000), 'tenant_id', 'counterparty_id', 'product_id', 'month', 'qty', 'weight_kg', 'amount', 'amount_net', 'uploaded_by')}`;
    }
    await rebuildHistory(tx as unknown as Sql, tenant, user.user_id, months);
    return rows.length;
  });

  return {
    months, lines: saved, kg: kgTotal, amount: amountTotal,
    newCounterparties: [...newCps.values()].map((c) => c.name),
    newProducts: newProds.size,
    excluded: [...excluded].map(([name, amount]) => ({ name, amount })).sort((a, b) => b.amount - a.amount),
    noCoef: [...noCoef].map(([name, amount]) => ({ name, amount })).sort((a, b) => b.amount - a.amount),
  };
}

/** Итоги «контрагент × месяц» для дашборда (план = факт прошлого года + прирост) — из строк по ассортименту. */
async function rebuildHistory(sql: Sql, tenant: string, userId: string, months: string[]) {
  if (!months.length) return;
  await sql`delete from sales_history where tenant_id = ${tenant} and month = any(${months}::date[])`;
  await sql`
    insert into sales_history (tenant_id, counterparty_id, month, weight_kg, amount_kzt, amount_vat, uploaded_by)
    select tenant_id, counterparty_id, month, greatest(sum(weight_kg), 0), sum(amount_net), sum(amount), ${userId}
    from sales_lines where tenant_id = ${tenant} and month = any(${months}::date[])
    group by tenant_id, counterparty_id, month`;
}

/** Не учитывать контрагента в анализе продаж: его строки удаляются, следующие загрузки их пропускают. */
export async function setSalesExcluded(sql: Sql, user: Actor, cpId: string, exclude: boolean) {
  const [cp] = await sql`select id, name from counterparties where id = ${cpId} and tenant_id = ${user.tenant_id}`;
  if (!cp) throw new PortalError('Контрагент не найден');
  await sql.begin(async (tx) => {
    await tx`update counterparties set sales_excluded = ${exclude}, updated_at = now() where id = ${cpId}`;
    if (exclude) {
      await tx`delete from sales_lines where tenant_id = ${user.tenant_id} and counterparty_id = ${cpId}`;
      await tx`delete from sales_history where tenant_id = ${user.tenant_id} and counterparty_id = ${cpId}`;
    }
  });
  return cp.name as string;
}

/**
 * Объединить контрагента из отчёта с основным (клиент сменил форму ТОО → ИП и т. п.): продажи переходят
 * на основного, наименование запоминается и при следующих загрузках идёт туда же.
 */
export async function mergeCounterparty(sql: Sql, user: Actor, fromId: string, intoId: string) {
  if (!fromId || !intoId || fromId === intoId) throw new PortalError('Выберите двух разных контрагентов');
  const rows = await sql`select id, name, guid_1c from counterparties where tenant_id = ${user.tenant_id} and id in (${fromId}, ${intoId})`;
  const from = rows.find((r) => r.id === fromId), into = rows.find((r) => r.id === intoId);
  if (!from || !into) throw new PortalError('Контрагент не найден');
  if (!String(from.guid_1c).startsWith(REPORT_GUID_PREFIX)) {
    throw new PortalError(`«${from.name}» пришёл из 1С: объединять можно только контрагентов, созданных из отчёта`);
  }
  await sql.begin(async (tx) => {
    await tx`
      insert into sales_lines (tenant_id, counterparty_id, product_id, month, qty, weight_kg, amount, amount_net, uploaded_by)
      select tenant_id, ${intoId}, product_id, month, qty, weight_kg, amount, amount_net, uploaded_by
      from sales_lines where tenant_id = ${user.tenant_id} and counterparty_id = ${fromId}
      on conflict (tenant_id, counterparty_id, product_id, month) do update set
        qty = sales_lines.qty + excluded.qty, weight_kg = sales_lines.weight_kg + excluded.weight_kg,
        amount = sales_lines.amount + excluded.amount, amount_net = sales_lines.amount_net + excluded.amount_net`;
    await tx`delete from sales_lines where tenant_id = ${user.tenant_id} and counterparty_id = ${fromId}`;
    await tx`
      insert into sales_history (tenant_id, counterparty_id, month, weight_kg, amount_kzt, amount_vat, uploaded_by)
      select tenant_id, ${intoId}, month, weight_kg, amount_kzt, amount_vat, ${user.user_id}
      from sales_history where tenant_id = ${user.tenant_id} and counterparty_id = ${fromId}
      on conflict (tenant_id, counterparty_id, month) do update set
        weight_kg = sales_history.weight_kg + excluded.weight_kg,
        amount_kzt = case when sales_history.amount_kzt is null and excluded.amount_kzt is null then null
                          else coalesce(sales_history.amount_kzt, 0) + coalesce(excluded.amount_kzt, 0) end,
        amount_vat = case when sales_history.amount_vat is null and excluded.amount_vat is null then null
                          else coalesce(sales_history.amount_vat, 0) + coalesce(excluded.amount_vat, 0) end`;
    await tx`delete from sales_history where tenant_id = ${user.tenant_id} and counterparty_id = ${fromId}`;
    await tx`update counterparty_aliases set counterparty_id = ${intoId} where tenant_id = ${user.tenant_id} and counterparty_id = ${fromId}`;
    await tx`
      insert into counterparty_aliases (tenant_id, name_norm, counterparty_id, name, created_by)
      values (${user.tenant_id}, ${normName(from.name)}, ${intoId}, ${from.name}, ${user.user_id})
      on conflict (tenant_id, name_norm) do update set counterparty_id = excluded.counterparty_id`;
    await tx`update counterparties set deleted = true, updated_at = now() where id = ${fromId}`;
  });
  return { from: from.name as string, into: into.name as string };
}
