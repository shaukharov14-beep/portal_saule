import { authenticate, fail, json, logExchange, toRejection, zodMessage, ExchangeError } from '@/lib/onec/http';
import { createdSchema, recordCreated } from '@/lib/onec/newclients';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 1С создала контрагента из портала и сообщает его GUID. Повтор с тем же GUID безопасен. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await authenticate(req);
  if (auth instanceof Response) return auth;
  const { sql, tenantId } = auth;
  const { id } = await ctx.params;

  const parsed = createdSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail(400, 'validation_error', zodMessage(parsed.error));

  try {
    const result = await sql.begin((tx) => recordCreated(tx, tenantId, id, parsed.data));
    await logExchange(sql, tenantId, 'counterparties/created', 'ok', { guid: parsed.data.guid, message: `${id}: ${result.status}` });
    return json({ portal_id: id, guid: parsed.data.guid, ...result });
  } catch (e) {
    const r = toRejection(e);
    await logExchange(sql, tenantId, 'counterparties/created', 'error', { guid: id, ...r });
    return fail(e instanceof ExchangeError ? e.status : 500, r.code, r.message);
  }
}
