import { db } from '@/lib/db';
import { authenticate, json } from '@/lib/onec/http';
import { pendingOrders } from '@/lib/onec/orders';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Подтверждённые заказы, по которым 1С должна создать «Счёт на оплату покупателю». */
export async function GET(req: Request) {
  const sql = db();
  const auth = await authenticate(req, sql);
  if (auth instanceof Response) return auth;
  return json({ orders: await pendingOrders(sql, auth) });
}
