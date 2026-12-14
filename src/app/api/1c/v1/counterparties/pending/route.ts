import { authenticate, json } from '@/lib/onec/http';
import { pendingCounterparties } from '@/lib/onec/newclients';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Клиенты, заведённые на портале и подписавшие договор: 1С создаёт у себя контрагента и договор. */
export async function GET(req: Request) {
  const auth = await authenticate(req);
  if (auth instanceof Response) return auth;
  const { sql, tenantId } = auth;
  return json({ counterparties: await pendingCounterparties(sql, tenantId) });
}
