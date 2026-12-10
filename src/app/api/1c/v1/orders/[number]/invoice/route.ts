import { db } from '@/lib/db';
import { authenticate, fail, json, logExchange, toRejection, zodMessage, ExchangeError } from '@/lib/onec/http';
import { invoiceSchema, recordInvoice } from '@/lib/onec/orders';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 1С сообщает, что по заказу создан счёт. Повторный вызов с тем же GUID безопасен. */
export async function POST(req: Request, ctx: { params: Promise<{ number: string }> }) {
  const sql = db();
  const auth = await authenticate(req, sql);
  if (auth instanceof Response) return auth;
  const { number } = await ctx.params;

  const parsed = invoiceSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail(400, 'validation_error', zodMessage(parsed.error));

  try {
    const result = await sql.begin((tx) => recordInvoice(tx, auth, number, parsed.data));
    await logExchange(sql, auth, 'orders/invoice', 'ok', { guid: number, message: result.status });
    return json({ order_id: number, ...result });
  } catch (e) {
    const r = toRejection(e);
    await logExchange(sql, auth, 'orders/invoice', 'error', { guid: number, ...r });
    return fail(e instanceof ExchangeError ? e.status : 500, r.code, r.message);
  }
}
