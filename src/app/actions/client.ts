'use server';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireClient } from '@/lib/auth';
import { db } from '@/lib/db';
import { todayKz, toMilli } from '@/lib/money';
import { backWith, CONTRACT_COOKIE, safeBack } from '@/lib/portal/context';
import { cancelByClient, loadClientContract, PortalError, submitCart } from '@/lib/portal/orders';
import { addOrderFile, confirmReceipt, getOrderSettings, removeOrderFile } from '@/lib/portal/orderflow';
import { catalogFor } from '@/lib/portal/catalog';
import { qtyStr, saveStockReport, suggestByStock } from '@/lib/portal/pick';

/** Как собран заказ (подбор по бюджету / по остаткам) — запоминается до отправки корзины. */
const BASIS_COOKIE = 'portal_basis';

/** Количество в единицах номенклатуры (тысячные): ввод в коробках/паллетах умножается на вложение. */
function toBaseMilli(raw: string, unit: string, p: { pack_qty: string | null; boxes_per_pallet: number | null } | undefined): bigint | null {
  const q = toMilli(raw);
  if (unit === 'unit' || !unit) return q;
  if (!p?.pack_qty) return null;
  const box = toMilli(String(p.pack_qty));
  if (unit === 'box') return (q * box) / 1000n;
  if (unit === 'pallet' && p.boxes_per_pallet) return (q * box * BigInt(p.boxes_per_pallet)) / 1000n;
  return null;
}
const milliStr = (m: bigint) => `${m / 1000n}.${(m % 1000n).toString().padStart(3, '0')}`;

export async function chooseContract(form: FormData) {
  const user = await requireClient();
  const id = String(form.get('contract_id') ?? '');
  await loadClientContract(db(), user, id);
  (await cookies()).set(CONTRACT_COOKIE, id, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 365 * 24 * 3600 });
  const ref = (await headers()).get('referer');
  let back = '/';
  try { if (ref) back = new URL(ref).pathname; } catch {}
  // Номер заказа другого договора не к месту — возвращаемся к списку.
  redirect(back.startsWith('/orders/') ? '/orders' : safeBack(back, '/'));
}

/** Устанавливает количество товара в корзине (0 — убрать). */
export async function setCartQty(form: FormData) {
  const user = await requireClient();
  const sql = db();
  const back = safeBack(form.get('back'), '/catalog');
  const contractId = String(form.get('contract_id') ?? '');
  const productId = String(form.get('product_id') ?? '');
  const raw = String(form.get('qty') ?? '').replace(',', '.').trim();

  if (!/^\d{1,9}(\.\d{1,3})?$/.test(raw || '0')) redirect(backWith(back, 'err', 'Количество — число, например 10 или 2.5'));
  try {
    await loadClientContract(sql, user, contractId);
  } catch (e) {
    redirect(backWith(back, 'err', (e as Error).message));
  }
  if (!raw || toMilli(raw) === 0n) {
    await sql`delete from cart_items where user_id = ${user.user_id} and contract_id = ${contractId} and product_id = ${productId}`;
  } else {
    const [p] = await sql`select id from products where id = ${productId} and tenant_id = ${user.tenant_id} and active`;
    if (!p) redirect(backWith(back, 'err', 'Товар не найден'));
    await sql`
      insert into cart_items (user_id, contract_id, product_id, qty) values (${user.user_id}, ${contractId}, ${productId}, ${raw})
      on conflict (user_id, contract_id, product_id) do update set qty = excluded.qty, updated_at = now()`;
  }
  revalidatePath('/', 'layout');
  redirect(back);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Каталог: отправляет в корзину сразу все позиции формы (поля qty_<id>).
 * Меняются только строки, где количество отличается от корзины; пусто или 0 — убрать из корзины.
 */
export async function setCartQtys(form: FormData) {
  const user = await requireClient();
  const sql = db();
  const back = safeBack(form.get('back'), '/catalog');
  const contractId = String(form.get('contract_id') ?? '');
  try {
    await loadClientContract(sql, user, contractId);
  } catch (e) {
    redirect(backWith(back, 'err', (e as Error).message));
  }

  const wanted = new Map<string, string>();
  const units = new Map<string, string>();
  for (const [k, v] of form.entries()) {
    if (!k.startsWith('qty_') || typeof v !== 'string' || !UUID_RE.test(k.slice(4))) continue;
    const raw = v.replace(/\s/g, '').replace(',', '.');
    if (!/^\d{1,9}(\.\d{1,3})?$/.test(raw || '0')) redirect(backWith(back, 'err', `Количество «${v.slice(0, 20)}» — должно быть число, например 10 или 2.5`));
    wanted.set(k.slice(4), raw && toMilli(raw) !== 0n ? raw : '');
    const u = String(form.get(`u_${k.slice(4)}`) ?? 'unit');
    if (u !== 'unit') units.set(k.slice(4), u);
  }
  if (wanted.size === 0) redirect(back);

  // Ввод в коробках и паллетах переводится в единицы номенклатуры.
  if (units.size > 0) {
    const ids = [...units.keys()];
    const packs = await sql`select id, pack_qty, boxes_per_pallet from products where id = any(${ids}::uuid[]) and tenant_id = ${user.tenant_id}`;
    const byId = new Map(packs.map((p) => [p.id as string, { pack_qty: p.pack_qty === null ? null : String(p.pack_qty), boxes_per_pallet: p.boxes_per_pallet as number | null }]));
    for (const [id, u] of units) {
      const raw = wanted.get(id);
      if (!raw) continue;
      const base = toBaseMilli(raw, u, byId.get(id));
      if (base === null) redirect(backWith(back, 'err', 'Для товара не заполнена упаковка — укажите количество в штуках'));
      if (base === 0n) wanted.set(id, '');
      else wanted.set(id, milliStr(base));
    }
  }

  const ids = [...wanted.keys()];
  const current = await sql`select product_id, qty from cart_items
    where user_id = ${user.user_id} and contract_id = ${contractId} and product_id = any(${ids}::uuid[])`;
  const had = new Map(current.map((c) => [c.product_id as string, toMilli(String(c.qty))]));
  const upserts: string[] = [];
  const deletes: string[] = [];
  for (const [id, qty] of wanted) {
    if (!qty) { if (had.has(id)) deletes.push(id); }
    else if (had.get(id) !== toMilli(qty)) upserts.push(id);
  }
  if (upserts.length + deletes.length === 0) redirect(back);

  if (upserts.length) {
    const ok = await sql`select id from products where id = any(${upserts}::uuid[]) and tenant_id = ${user.tenant_id} and active`;
    if (ok.length !== upserts.length) redirect(backWith(back, 'err', 'Часть товаров не найдена — обновите страницу'));
  }
  await sql.begin(async (tx) => {
    if (deletes.length) {
      await tx`delete from cart_items where user_id = ${user.user_id} and contract_id = ${contractId} and product_id = any(${deletes}::uuid[])`;
    }
    for (const id of upserts) {
      await tx`
        insert into cart_items (user_id, contract_id, product_id, qty) values (${user.user_id}, ${contractId}, ${id}, ${wanted.get(id)!})
        on conflict (user_id, contract_id, product_id) do update set qty = excluded.qty, updated_at = now()`;
    }
  });
  const basis = String(form.get('basis') ?? '');
  if (basis === 'budget' || basis === 'stock') {
    (await cookies()).set(BASIS_COOKIE, basis, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 24 * 3600 });
  }
  revalidatePath('/', 'layout');
  const parts = [];
  if (upserts.length) parts.push(`в корзине обновлено позиций: ${upserts.length}`);
  if (deletes.length) parts.push(`убрано: ${deletes.length}`);
  const msg = parts.join(', ');
  redirect(backWith(back, 'ok', msg.charAt(0).toUpperCase() + msg.slice(1)));
}

export async function clearCart(form: FormData) {
  const user = await requireClient();
  await db()`delete from cart_items where user_id = ${user.user_id} and contract_id = ${String(form.get('contract_id') ?? '')}`;
  revalidatePath('/', 'layout');
  redirect('/cart');
}

export async function placeOrder(form: FormData) {
  const user = await requireClient();
  const comment = String(form.get('comment') ?? '').trim().slice(0, 1000) || null;
  const jar = await cookies();
  const b = jar.get(BASIS_COOKIE)?.value;
  const basis = b === 'budget' || b === 'stock' ? b : 'manual';
  const delivery = form.get('delivery_method') === 'pickup' ? 'pickup' : 'delivery';
  let res;
  try {
    res = await submitCart(db(), user, String(form.get('contract_id') ?? ''), comment, { basis, delivery });
  } catch (e) {
    if (e instanceof PortalError) redirect(backWith('/cart', 'err', e.message));
    throw e;
  }
  jar.delete(BASIS_COOKIE);
  revalidatePath('/', 'layout');
  const msg = res.status === 'needs_approval'
    ? 'Заказ отправлен. Он требует согласования менеджера — причина указана ниже.'
    : 'Заказ отправлен менеджеру на подтверждение.';
  redirect(backWith(`/orders/${encodeURIComponent(res.number)}`, 'ok', msg));
}

export async function cancelOrder(form: FormData) {
  const user = await requireClient();
  const number = String(form.get('number') ?? '');
  const back = `/orders/${encodeURIComponent(number)}`;
  try {
    await cancelByClient(db(), user, number);
  } catch (e) {
    if (e instanceof PortalError) redirect(backWith(back, 'err', e.message));
    throw e;
  }
  redirect(backWith(back, 'ok', 'Заказ отменён'));
}

async function orderStep(form: FormData, run: (number: string) => Promise<void>, ok: string) {
  const number = String(form.get('number') ?? '');
  const back = `/orders/${encodeURIComponent(number)}`;
  try {
    await run(number);
  } catch (e) {
    if (e instanceof PortalError) redirect(backWith(back, 'err', e.message));
    throw e;
  }
  revalidatePath('/', 'layout');
  redirect(backWith(back, 'ok', ok));
}

export async function clientUploadOrderFile(form: FormData) {
  const user = await requireClient();
  await orderStep(form, (n) => addOrderFile(db(), user, n, form), 'Файл приложен к заказу, менеджер его видит');
}

export async function clientRemoveOrderFile(form: FormData) {
  const user = await requireClient();
  await orderStep(form, (n) => removeOrderFile(db(), user, n, String(form.get('id') ?? '')), 'Файл удалён');
}

export async function clientReceipt(form: FormData) {
  const user = await requireClient();
  const kind = form.get('kind') === 'claim' ? 'claim' : 'received';
  const comment = String(form.get('comment') ?? '').slice(0, 1000);
  await orderStep(form, (n) => confirmReceipt(db(), user, n, kind, comment),
    kind === 'claim' ? 'Претензия отправлена менеджеру' : 'Спасибо! Заказ завершён');
}

/** Заказ по остаткам: шаг 1 — клиент ввёл остатки, считаем предложение и сохраняем снимок остатков. */
export async function stockPick(form: FormData) {
  const user = await requireClient();
  const sql = db();
  const back = '/catalog/pick?mode=stock';
  const contractId = String(form.get('contract_id') ?? '');
  let contract;
  try {
    contract = await loadClientContract(sql, user, contractId);
  } catch (e) {
    redirect(backWith(back, 'err', (e as Error).message));
  }
  const inBoxes = form.get('stock_unit') === 'box';
  const catalog = await catalogFor(sql, user.tenant_id, contract, todayKz());
  const byId = new Map(catalog.map((i) => [i.product_id, i]));
  const stock = new Map<string, number>();
  for (const [k, v] of form.entries()) {
    if (!k.startsWith('stock_') || typeof v !== 'string' || !UUID_RE.test(k.slice(6))) continue;
    const raw = v.replace(/\s/g, '').replace(',', '.');
    if (raw === '') continue;
    if (!/^\d{1,9}(\.\d{1,3})?$/.test(raw)) redirect(backWith(back, 'err', `Остаток «${v.slice(0, 20)}» — должно быть число`));
    const item = byId.get(k.slice(6));
    if (!item) continue;
    const box = item.pack_qty ? Number(item.pack_qty) : null;
    stock.set(item.product_id, inBoxes && box ? Number(raw) * box : Number(raw));
  }
  if (stock.size === 0) redirect(backWith(back, 'err', 'Введите остаток хотя бы по одной позиции (0 — если товара нет)'));
  const { stock_cover_days } = await getOrderSettings(sql, user.tenant_id);
  const lines = await suggestByStock(sql, user.tenant_id, user.counterparty_id, catalog, stock, stock_cover_days);
  const id = await saveStockReport(sql, user, contract.id, stock_cover_days,
    lines.map((l) => ({ product_id: l.item.product_id, stock: l.stock, daily: l.daily, qty: Number(qtyStr(l.qty)) })));
  redirect(`/catalog/pick?mode=stock&report=${id}`);
}
