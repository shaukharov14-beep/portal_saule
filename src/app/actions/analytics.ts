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
import { rebuildFromExchange } from '@/lib/portal/dailysales';
import { importSalesReport, mergeCounterparty, setSalesExcluded } from '@/lib/portal/salesreport';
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
const dayLabel = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
const money = (x: number) => `${Math.round(x).toLocaleString('ru-RU').replace(/\u00a0/g, ' ')} ₸`;

export async function uploadSalesReport(form: FormData) {
  const u = await requireManager();
  await run('/manager/reports/data', async () => {
    const r = await importSalesReport(db(), u, form);
    const period = r.byDay
      ? `по дням ${dayLabel(r.from)} – ${dayLabel(r.to)}`
      : `${monthLabel(r.months[0])} – ${monthLabel(r.months[r.months.length - 1])}`;
    const parts = [
      `Отчёт загружен: ${period}, ${r.lines} строк, ${Math.round(r.kg / 100) / 10} т, ${money(r.amount)} с НДС.`,
    ];
    if (r.byDay) parts.push('Эти дни взяты из отчёта: обмен с 1С их больше не перезаписывает.');
    if (r.newCounterparties.length) parts.push(`Новых контрагентов: ${r.newCounterparties.length}.`);
    if (r.newProducts) parts.push(`Новых товаров: ${r.newProducts}.`);
    if (r.excluded.length) parts.push(`Не учтены (исключены из анализа): ${r.excluded.map((e) => e.name).join(', ')}.`);
    if (r.noCoef.length) {
      const sum = r.noCoef.reduce((s, x) => s + x.amount, 0);
      parts.push(`Без коэффициента в кг пропущено позиций: ${r.noCoef.length} на ${money(sum)}.`);
    }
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

/** Пересобрать продажи по дням из реализаций обмена; с галочкой — снять загруженные отчёты за эти дни. */
export async function rebuildDailySales(form: FormData) {
  const u = await requireManager();
  const from = String(form.get('from') ?? ''), to = String(form.get('to') ?? '');
  const drop = form.get('drop_reports') === 'on';
  await run('/manager/reports/data', async () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) throw new PortalError('Укажите период: с какой по какую дату');
    const r = await rebuildFromExchange(db(), u.tenant_id, from, to, drop);
    return `Продажи ${dayLabel(from)} – ${dayLabel(to)} пересобраны из обмена: дней с реализациями ${r.days}` +
      (drop ? `, снято дней отчёта ${r.dropped}` : '. Дни загруженных отчётов не менялись');
  });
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
