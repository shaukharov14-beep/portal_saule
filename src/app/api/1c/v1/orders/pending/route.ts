import { authenticate, json } from '@/lib/onec/http';
import { pendingOrders } from '@/lib/onec/orders';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Подтверждённые заказы, по которым 1С должна создать «Счёт на оплату покупателю». */
export async function GET(req: Request) {
  const auth = await authenticate(req);
  if (auth instanceof Response) return auth;
  const { sql, tenantId } = auth;
  return json({ orders: await pendingOrders(sql, tenantId) });
}
