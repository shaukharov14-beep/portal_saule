import Link from 'next/link';
import { notFound } from 'next/navigation';
import { managerConfirm, managerReject, managerRetry } from '@/app/actions/manager';
import { OrderView } from '@/components/OrderView';
import { Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtDateTime, fmtMoney } from '@/lib/money';
import { loadOrder } from '@/lib/portal/queries';

export default async function ManagerOrderPage({ params, searchParams }: {
  params: Promise<{ number: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [{ number }, sp] = await Promise.all([params, searchParams]);
  const user = await requireManager();
  const sql = db();
  const data = await loadOrder(sql, user.tenant_id, decodeURIComponent(number));
  if (!data) notFound();
  const o = data.order;
  const [bal] = await sql`select * from balances where contract_id = ${o.contract_id}`;
  const [contract] = await sql`select credit_limit, payment_delay_days from contracts where id = ${o.contract_id}`;
  const canDecide = ['submitted', 'needs_approval'].includes(o.status);
  const canReject = canDecide || (o.status === 'confirmed' && !o.invoice_guid_1c);
  const cur = o.currency;

  return (
    <div className="stack">
      <div><Link href="/manager/orders" className="small">← Все заказы</Link></div>
      <Flash ok={sp.ok} error={sp.err} />
      <OrderView data={data} forManager actions={o.exchange_error_code && o.status === 'confirmed' && (
        <form action={managerRetry}>
          <input type="hidden" name="number" value={o.number} />
          <button className="btn primary">Повторить отправку в 1С</button>
        </form>
      )} />

      <div className="grid-2">
        <section className="card">
          <h2>Взаиморасчёты по договору</h2>
          {bal ? (
            <dl className="dl">
              <dt>Задолженность</dt><dd>{fmtMoney(String(bal.debt), cur)}</dd>
              <dt>Просрочено</dt><dd style={Number(bal.overdue) > 0 ? { color: 'var(--bad)', fontWeight: 600 } : undefined}>{fmtMoney(String(bal.overdue), cur)}</dd>
              <dt>Аванс</dt><dd>{fmtMoney(String(bal.advance), cur)}</dd>
              <dt>Кредитный лимит</dt><dd>{contract.credit_limit ? fmtMoney(String(contract.credit_limit), cur) : 'не задан'}</dd>
              <dt>Отсрочка</dt><dd>{contract.payment_delay_days} дн.</dd>
              <dt>Данные 1С на</dt><dd>{fmtDateTime(bal.as_of)}</dd>
            </dl>
          ) : <p className="muted">Сальдо по договору из 1С ещё не приходило.</p>}
          <p className="small" style={{ marginTop: 12 }}><Link href={`/manager/clients/${o.cp_id}`}>Карточка контрагента →</Link></p>
        </section>

        {(canDecide || canReject) && (
          <section className="card stack" style={{ gap: 14 }}>
            <h2 style={{ margin: 0 }}>Решение</h2>
            {canDecide && (
              <form action={managerConfirm} className="stack" style={{ gap: 10 }}>
                <input type="hidden" name="number" value={o.number} />
                <label className="field">Комментарий (необязательно)<textarea name="comment" maxLength={1000} /></label>
                <div><button className="btn primary">{o.status === 'needs_approval' ? 'Согласовать и подтвердить' : 'Подтвердить'}</button></div>
                <p className="small muted" style={{ margin: 0 }}>После подтверждения 1С создаст «Счёт на оплату» при следующем обмене.</p>
              </form>
            )}
            {canReject && (
              <form action={managerReject} className="stack" style={{ gap: 10, borderTop: canDecide ? '1px solid var(--line)' : 0, paddingTop: canDecide ? 14 : 0 }}>
                <input type="hidden" name="number" value={o.number} />
                <label className="field">Причина отклонения (увидит контрагент)<textarea name="comment" required maxLength={1000} /></label>
                <div><button className="btn danger">Отклонить заказ</button></div>
              </form>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
