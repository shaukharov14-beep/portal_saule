import { authenticate, fail, json, logExchange, toRejection, zodMessage, ExchangeError } from '@/lib/onec/http';
import { cpErrorSchema, recordCpError } from '@/lib/onec/newclients';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 1С не смогла создать контрагента из портала: он уходит из pending, пока менеджер не повторит. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await authenticate(req);
  if (auth instanceof Response) return auth;
  const { sql, tenantId } = auth;
  const { id } = await ctx.params;

  const parsed = cpErrorSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail(400, 'validation_error', zodMessage(parsed.error));

  try {
    await sql.begin((tx) => recordCpError(tx, tenantId, id, parsed.data));
    await logExchange(sql, tenantId, 'counterparties/error', 'error', { guid: id, code: parsed.data.code, message: parsed.data.message });
    return json({ portal_id: id, status: 'error_recorded' });
  } catch (e) {
    const r = toRejection(e);
    return fail(e instanceof ExchangeError ? e.status : 500, r.code, r.message);
  }
}
