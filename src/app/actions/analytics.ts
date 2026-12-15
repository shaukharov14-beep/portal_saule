'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { backWith, safeBack } from '@/lib/portal/context';
import { PortalError } from '@/lib/portal/orders';
import {
  addExpense, clearHistoryYear, importCosts, importHistory, removeExpense, saveSettings, setExpenseStatus, type ImportResult,
} from '@/lib/portal/analytics';
import { importSalesReport, mergeCounterparty, setSalesExcluded } from '@/lib/portal/salesreport';
import { republishPortalCatalogs } from '@/lib/portal/manual';
import { rematchProducts } from '@/lib/portal/pricing';
import { MONTHS_SHORT } from '@/lib/fmt';

async function run(back: string, fn: () => Promise<string>) {
  let ok: string;
  try {
    ok = await fn();
  } catch (e) {
    if (e instanceof PortalError) redirect(backWith(back, 'err', e.message));
    throw e;
  }
  revalidatePath('/manager', 'layout');
  redirect(backWith(back, 'ok', ok));
}

function report(r: ImportResult, what: string) {
  const head = `Загружено: ${r.saved} ${what}.`;
  if (!r.skipped.length) return head;
  const more = r.skipped.length > 8 ? ` …и ещё ${r.skipped.length - 8}` : '';
  return `${head} Пропущено ${r.skipped.length}: ${r.skipped.slice(0, 8).join('; ')}${more}`;
}

export async function uploadCosts(form: FormData) {
  const u = await requireManager();
  await run('/manager/costs', async () => report(await importCosts(db(), u, form), 'позиций'));
}

export async function uploadHistory(form: FormData) {
  const u = await requireManager();
  await run('/manager/reports/data', async () => report(await importHistory(db(), u, form), 'строк «контрагент × месяц»'));
}

const monthLabel = (m: string) => `${MONTHS_SHORT[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const money = (x: number) => `${Math.round(x).toLocaleString('ru-RU').replace(/\u00a0/g, ' ')} ₸`;

export async function uploadSalesReport(form: FormData) {
  const u = await requireManager();
  await run('/manager/reports/data', async () => {
    const r = await importSalesReport(db(), u, form);
    const parts = [
      `Отчёт загружен: ${monthLabel(r.months[0])} – ${monthLabel(r.months[r.months.length - 1])}, ${r.lines} строк, ${Math.round(r.kg / 100) / 10} т, ${money(r.amount)} с НДС.`,
    ];
    if (r.newCounterparties.length) parts.push(`Новых контрагентов: ${r.newCounterparties.length}.`);
    if (r.newProducts) parts.push(`Новых товаров: ${r.newProducts}.`);
    if (r.excluded.length) parts.push(`Не учтены (исключены из анализа): ${r.excluded.map((e) => e.name).join(', ')}.`);
    if (r.noCoef.length) {
      const sum = r.noCoef.reduce((s, x) => s + x.amount, 0);
      parts.push(`Без коэффициента в кг пропущено позиций: ${r.noCoef.length} на ${money(sum)}.`);
    }
    // Ассортимент заказов сверяется с отчётом: новые товары отчёта связываются с позициями прайса.
    const linked = await rematchProducts(db(), u);
    if (linked) {
      const n = await republishPortalCatalogs(db(), u);
      parts.push(`Связано с позициями прайса: ${linked}${n ? ', каталог клиентов обновлён' : ''}.`);
    }
    const [{ n: unlinked }] = await db()`select count(*)::int as n from price_items where tenant_id = ${u.tenant_id} and active and product_id is null`;
    if (unlinked) parts.push(`Позиций прайса без товара из отчёта: ${unlinked} — «Товары → Сверка с отчётом 1С».`);
    return parts.join(' ');
  });
}

export async function toggleSalesExcluded(form: FormData) {
  const u = await requireManager();
  const exclude = form.get('exclude') === '1';
  await run(safeBack(form.get('back'), '/manager/reports/data'), async () => {
    const name = await setSalesExcluded(db(), u, String(form.get('id') ?? ''), exclude);
    return exclude
      ? `«${name}» не учитывается в анализе продаж, его продажи из отчётов удалены`
      : `«${name}» снова учитывается: загрузите отчёт 1С ещё раз, чтобы вернуть его продажи`;
  });
}

export async function mergeCounterparties(form: FormData) {
  const u = await requireManager();
  await run(safeBack(form.get('back'), '/manager/reports/data'), async () => {
    const r = await mergeCounterparty(db(), u, String(form.get('from') ?? ''), String(form.get('into') ?? ''));
    return `«${r.from}» объединён с «${r.into}»: продажи перенесены, следующие отчёты пойдут туда же`;
  });
}

export async function clearHistory(form: FormData) {
  const u = await requireManager();
  const year = Number(form.get('year'));
  await run('/manager/reports/data', async () => { await clearHistoryYear(db(), u, year); return `История за ${year} год удалена`; });
}

export async function updateAnalyticsSettings(form: FormData) {
  const u = await requireManager();
  await run(safeBack(form.get('back'), '/manager/reports/data'), async () => { await saveSettings(db(), u, form); return 'Настройки сохранены'; });
}

export async function createExpense(form: FormData) {
  const u = await requireManager();
  await run(safeBack(form.get('back'), '/manager/marketing'), async () => { await addExpense(db(), u, form); return 'Затраты добавлены'; });
}

export async function changeExpenseStatus(form: FormData) {
  const u = await requireManager();
  await run(safeBack(form.get('back'), '/manager/marketing'), async () => {
    await setExpenseStatus(db(), u, String(form.get('id') ?? ''), String(form.get('status') ?? ''));
    return 'Статус изменён';
  });
}

export async function deleteExpense(form: FormData) {
  const u = await requireManager();
  await run(safeBack(form.get('back'), '/manager/marketing'), async () => {
    await removeExpense(db(), u, String(form.get('id') ?? ''));
    return 'Запись удалена';
  });
}
