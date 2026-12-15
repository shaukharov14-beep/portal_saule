import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { todayKz } from '@/lib/money';
import { contractsRegistryXlsx } from '@/lib/portal/contractsRegistry';

// Реестр всех договоров одним файлом Excel со ссылками на договоры.
export async function GET(req: Request) {
  const user = await requireManager();
  const xlsx = await contractsRegistryXlsx(db(), user.tenant_id, new URL(req.url).origin);
  return new Response(new Uint8Array(xlsx), {
    headers: {
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-disposition': `attachment; filename="reestr-dogovorov-${todayKz()}.xlsx"`,
      'cache-control': 'no-store',
    },
  });
}
