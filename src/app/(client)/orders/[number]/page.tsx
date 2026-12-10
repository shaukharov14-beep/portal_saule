import { notFound } from 'next/navigation';
import { cancelOrder } from '@/app/actions/client';
import { OrderView } from '@/components/OrderView';
import { Flash } from '@/components/ui';
import { clientContext } from '@/lib/portal/context';
import { loadOrder } from '@/lib/portal/queries';

export default async function ClientOrderPage({ params, searchParams }: {
  params: Promise<{ number: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [{ number }, sp] = await Promise.all([params, searchParams]);
  const { user, sql } = await clientContext();
  const data = await loadOrder(sql, user.tenant_id, decodeURIComponent(number), user.counterparty_id);
  if (!data) notFound();
  const canCancel = ['submitted', 'needs_approval'].includes(data.order.status);
  return (
    <div className="stack">
      <Flash ok={sp.ok} error={sp.err} />
      <OrderView data={data} actions={canCancel && (
        <form action={cancelOrder}>
          <input type="hidden" name="number" value={data.order.number} />
          <button className="btn danger">Отменить заказ</button>
        </form>
      )} />
    </div>
  );
}
