import Link from 'next/link';
import { Empty, OrderBadge, PaymentBadge } from '@/components/ui';
import { fmtDate, fmtMoney } from '@/lib/money';
import { clientContext } from '@/lib/portal/context';

const FILTERS: Record<string, { label: string; statuses: string[] | null }> = {
  active: { label: 'В работе', statuses: ['submitted', 'needs_approval', 'confirmed', 'invoiced', 'shipped'] },
  closed: { label: 'Завершённые', statuses: ['closed', 'rejected', 'cancelled'] },
  all: { label: 'Все', statuses: null },
};

export default async function OrdersPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const { user, sql } = await clientContext();
  const key = sp.f && FILTERS[sp.f] ? sp.f : 'active';
  const f = FILTERS[key];
  const orders = await sql`
    select o.number, o.order_date, o.status, o.payment_status, o.total, o.paid_amount, o.currency,
           o.invoice_number, c.number as contract_number,
           (select count(*) from order_lines l where l.order_id = o.id)::int as lines
    from orders o join contracts c on c.id = o.contract_id
    where o.tenant_id = ${user.tenant_id} and o.counterparty_id = ${user.counterparty_id}
      ${f.statuses ? sql`and o.status in ${sql(f.statuses)}` : sql``}
    order by o.created_at desc limit 200`;

  return (
    <div className="stack">
      <div className="page-head"><h1>Заказы</h1><Link href="/catalog" className="btn primary">Новый заказ</Link></div>
      <nav className="tabs" style={{ marginBottom: 0 }}>
        {Object.entries(FILTERS).map(([k, v]) => (
          <Link key={k} href={`/orders?f=${k}`} aria-current={k === key ? 'page' : undefined}>{v.label}</Link>
        ))}
      </nav>
      <div className="card flush">
        {orders.length === 0 ? <Empty>Заказов нет.</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Заказ</th><th className="hide-sm">Договор</th><th>Статус</th><th>Оплата</th><th className="hide-sm">Счёт</th><th className="num">Сумма</th></tr></thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.number}>
                  <td><Link href={`/orders/${o.number}`}>{o.number}</Link><div className="small muted">{fmtDate(o.order_date)} · {o.lines} поз.</div></td>
                  <td className="hide-sm muted">{o.contract_number}</td>
                  <td><OrderBadge status={o.status} /></td>
                  <td>{o.invoice_number ? <PaymentBadge status={o.payment_status} /> : <span className="muted small">—</span>}</td>
                  <td className="hide-sm">{o.invoice_number ?? <span className="muted small">—</span>}</td>
                  <td className="num">{fmtMoney(String(o.total), o.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </div>
    </div>
  );
}
