import { authenticate, json, logExchange } from '@/lib/onec/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Проверка связи и токена. 1С вызывает при старте обмена. */
export async function GET(req: Request) {
  const auth = await authenticate(req);
  if (auth instanceof Response) return auth;
  const { sql, tenantId } = auth;
  const [t] = await sql`select name from tenants where id = ${tenantId}`;
  await logExchange(sql, tenantId, 'ping', 'ok');
  return json({ ok: true, tenant: t?.name ?? null, server_time: new Date().toISOString(), api_version: 'v1' });
}
