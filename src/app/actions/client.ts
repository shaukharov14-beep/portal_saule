'use server';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireClient } from '@/lib/auth';
import { db } from '@/lib/db';
import { toMilli } from '@/lib/money';
import { backWith, CONTRACT_COOKIE, safeBack } from '@/lib/portal/context';
import { cancelByClient, loadClientContract, PortalError, submitCart } from '@/lib/portal/orders';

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

export async function clearCart(form: FormData) {
  const user = await requireClient();
  await db()`delete from cart_items where user_id = ${user.user_id} and contract_id = ${String(form.get('contract_id') ?? '')}`;
  revalidatePath('/', 'layout');
  redirect('/cart');
}

export async function placeOrder(form: FormData) {
  const user = await requireClient();
  const comment = String(form.get('comment') ?? '').trim().slice(0, 1000) || null;
  let res;
  try {
    res = await submitCart(db(), user, String(form.get('contract_id') ?? ''), comment);
  } catch (e) {
    if (e instanceof PortalError) redirect(backWith('/cart', 'err', e.message));
    throw e;
  }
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
