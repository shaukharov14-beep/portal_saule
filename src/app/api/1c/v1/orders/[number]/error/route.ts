import { authenticate, fail, json, logExchange, toRejection, zodMessage, ExchangeError } from '@/lib/onec/http';
import { orderErrorSchema, recordOrderError } from '@/lib/onec/orders';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 1С не смогла создать счёт: заказ получает ошибку и перестаёт отдаваться в pending, пока менеджер не повторит. */
export async function POST(req: Request, ctx: { params: Promise<{ number: string }> }) {
  const auth = await authenticate(req);
  if (auth instanceof Response) return auth;
  const { sql, tenantId } = auth;
  const { number } = await ctx.params;

  const parsed = orderErrorSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail(400, 'validation_error', zodMessage(parsed.error));

  try {
    await sql.begin((tx) => recordOrderError(tx, tenantId, number, parsed.data));
    await logExchange(sql, tenantId, 'orders/error', 'error', { guid: number, code: parsed.data.code, message: parsed.data.message });
    return json({ order_id: number, status: 'error_recorded' });
  } catch (e) {
    const r = toRejection(e);
    return fail(e instanceof ExchangeError ? e.status : 500, r.code, r.message);
  }
}
