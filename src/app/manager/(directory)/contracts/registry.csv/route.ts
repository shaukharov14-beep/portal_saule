import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { todayKz } from '@/lib/money';
import { contractsRegistryCsv } from '@/lib/portal/contractsRegistry';

// Реестр всех договоров одним файлом (открывается в Excel).
export async function GET() {
  const user = await requireManager();
  const csv = await contractsRegistryCsv(db(), user.tenant_id);
  return new Response(csv, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="reestr-dogovorov-${todayKz()}.csv"`,
      'cache-control': 'no-store',
    },
  });
}
