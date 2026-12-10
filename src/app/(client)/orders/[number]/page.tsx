import { notFound } from 'next/navigation';
import { cancelOrder } from '@/app/actions/client';
import { ConfirmButton } from '@/components/ConfirmButton';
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
          <ConfirmButton className="btn danger" tone="danger"
            title={`Отменить заказ ${data.order.number}?`}
            message="Заказ будет отменён. Чтобы восстановить его, придётся оформить заказ заново."
            confirmLabel="Да, отменить заказ" cancelLabel="Не отменять">
            Отменить заказ
          </ConfirmButton>
        </form>
      )} />
    </div>
  );
}
