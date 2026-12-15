import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { todayKz } from '@/lib/money';
import { pendingOrdersCsv } from '@/lib/portal/manual';

// Подтверждённые заказы без счёта — файл для ввода в 1С (открывается в Excel).
export async function GET(req: Request) {
  const user = await requireManager();
  const number = new URL(req.url).searchParams.get('number')?.slice(0, 40) || undefined;
  const csv = await pendingOrdersCsv(db(), user.tenant_id, number);
  const name = number ? `zakaz-${number.replace(/[^\w-]/g, '_')}.csv` : `zakazy-dlya-1c-${todayKz()}.csv`;
  return new Response(csv, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'no-store',
    },
  });
}
