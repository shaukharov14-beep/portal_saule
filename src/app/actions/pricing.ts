'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { backWith, safeBack } from '@/lib/portal/context';
import { PortalError } from '@/lib/portal/orders';
import { republishPortalCatalogs } from '@/lib/portal/manual';
import {
  addPriceItem, addReportProduct, importBasePrices, rematchProducts, saveBasePrices, saveChannel, savePriceLinks,
  setChannelActive, setItemActive,
} from '@/lib/portal/pricing';

// Блок «Товары» — только сотрудники фабрики (requireManager отправляет клиента в его кабинет).

async function run(back: string, fn: () => Promise<string>, next?: (ok: string) => string) {
  let ok: string;
  try {
    ok = await fn();
  } catch (e) {
    if (e instanceof PortalError) redirect(backWith(back, 'err', e.message));
    throw e;
  }
  revalidatePath('/manager/products', 'layout');
  redirect(backWith(next ? next(ok) : back, 'ok', ok));
}

export async function uploadPriceList(form: FormData) {
  const u = await requireManager();
  await run('/manager/products', async () => {
    const r = await importBasePrices(db(), u, form);
    const refreshed = r.matched ? await refreshCatalogs(u) : '';
    const parts = [`Позиций в файле: ${r.created + r.changed + r.same}`, `новых ${r.created}`, `цен изменено ${r.changed}`, `без изменений ${r.same}`, `связано с 1С ${r.matched}`];
    const skip = r.skipped.length ? ` Пропущено ${r.skipped.length}: ${r.skipped.slice(0, 6).join('; ')}` : '';
    return parts.join(', ') + '.' + skip + refreshed;
  });
}

export async function updateBasePrices(form: FormData) {
  const u = await requireManager();
  await run(safeBack(form.get('back'), '/manager/products'), async () => {
    const n = await saveBasePrices(db(), u, form);
    return n ? `Изменено базовых цен: ${n}` : 'Цены не изменились';
  }, () => '/manager/products');
}

export async function createPriceItem(form: FormData) {
  const u = await requireManager();
  await run(safeBack(form.get('back'), '/manager/products'), async () => { await addPriceItem(db(), u, form); return 'Позиция добавлена'; });
}

export async function togglePriceItem(form: FormData) {
  const u = await requireManager();
  // Кнопка внутри формы цен: toggle = «id:1» (вернуть) или «id:0» (вывести).
  const [id, flag] = String(form.get('toggle') ?? '').split(':');
  const active = flag === '1';
  await run(safeBack(form.get('back'), '/manager/products'), async () => {
    await setItemActive(db(), u, id ?? '', active);
    return active ? 'Позиция возвращена в ассортимент' : 'Позиция выведена из ассортимента';
  });
}

/** Ассортимент каталогов клиентов (опубликованные каналы) обновляется сразу после изменения связей; цены прежних позиций не меняются. */
async function refreshCatalogs(u: Parameters<typeof republishPortalCatalogs>[1]) {
  const n = await republishPortalCatalogs(db(), u);
  revalidatePath('/', 'layout');
  return n ? ` Ассортимент каталога клиентов обновлён (каналов: ${n}).` : '';
}

export async function matchPriceItems(form: FormData) {
  const u = await requireManager();
  await run(safeBack(form.get('back'), '/manager/products/match'), async () => {
    const n = await rematchProducts(db(), u);
    return `Связано с товарами отчёта 1С: ${n}.` + (n ? await refreshCatalogs(u) : '');
  });
}

export async function linkPriceItems(form: FormData) {
  const u = await requireManager();
  await run('/manager/products/match', async () => {
    const n = await savePriceLinks(db(), u, form);
    return n ? `Изменено связей: ${n}.` + await refreshCatalogs(u) : 'Связи не изменились';
  });
}

export async function addFromReport(form: FormData) {
  const u = await requireManager();
  await run('/manager/products/match', async () => {
    const name = await addReportProduct(db(), u, form);
    return `«${name}» добавлена в ассортимент.` + await refreshCatalogs(u);
  });
}

export async function updateChannel(form: FormData) {
  const u = await requireManager();
  const id = String(form.get('id') ?? '');
  await run(id ? `/manager/products/channels/${id}` : '/manager/products/channels/new', async () => {
    await saveChannel(db(), u, form);
    return id ? 'Канал сохранён' : 'Канал добавлен';
  }, () => '/manager/products/channels');
}

export async function toggleChannel(form: FormData) {
  const u = await requireManager();
  const active = form.get('active') === '1';
  await run('/manager/products/channels', async () => {
    await setChannelActive(db(), u, String(form.get('id') ?? ''), active);
    return active ? 'Канал включён' : 'Канал отключён';
  });
}
