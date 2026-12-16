import Link from 'next/link';
import { Empty, OrderBadge, PaymentBadge } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtDate, fmtMoney } from '@/lib/money';

const FILTERS: Record<string, { label: string; where: string[] | null }> = {
  waiting: { label: 'Ждут подтверждения', where: ['submitted', 'needs_approval'] },
  inwork: { label: 'В работе', where: ['confirmed', 'invoiced', 'shipped'] },
  done: { label: 'Завершённые', where: ['closed', 'rejected', 'cancelled'] },
  all: { label: 'Все', where: null },
};

export default async function ManagerOrders({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const key = sp.f && FILTERS[sp.f] ? sp.f : 'waiting';
  const f = FILTERS[key];
  const q = (sp.q ?? '').trim();
  const orders = await sql`
    select o.number, o.order_date, o.status, o.payment_status, o.total, o.currency, o.invoice_number,
           o.exchange_error_code, o.approval_reason, cp.name as counterparty, c.number as contract_number
    from orders o
    join counterparties cp on cp.id = o.counterparty_id
    join contracts c on c.id = o.contract_id
    where o.tenant_id = ${user.tenant_id}
      ${f.where ? sql`and o.status in ${sql(f.where)}` : sql``}
      ${q ? sql`and (o.number ilike ${'%' + q + '%'} or cp.name ilike ${'%' + q + '%'} or o.invoice_number ilike ${'%' + q + '%'})` : sql``}
    order by ${key === 'waiting' ? sql`o.created_at asc` : sql`o.created_at desc`}
    limit 300`;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>OMS — управление заказами</h1>
          <p className="muted" style={{ margin: 0 }}>Дистрибьютор сам собирает заказ в кабинете, портал проверяет коммерческие правила: цены и скидки по договору, кредитный лимит, просрочку, готовность к отгрузке. Менеджер подтверждает и решает исключения.</p>
        </div>
        <form className="row" method="get">
          <input type="hidden" name="f" value={key} />
          <input name="q" defaultValue={q} placeholder="Номер, контрагент, счёт" />
          <button className="btn">Найти</button>
        </form>
      </div>
      <nav className="tabs" style={{ marginBottom: 0 }}>
        {Object.entries(FILTERS).map(([k, v]) => (
          <Link key={k} href={`/manager/orders?f=${k}${q ? `&q=${encodeURIComponent(q)}` : ''}`} aria-current={k === key ? 'page' : undefined}>{v.label}</Link>
        ))}
      </nav>
      <div className="card flush">
        {orders.length === 0 ? <Empty>Заказов нет.</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Заказ</th><th>Контрагент</th><th>Статус</th><th className="hide-sm">Оплата</th><th className="num">Сумма</th></tr></thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.number}>
                  <td><Link href={`/manager/orders/${o.number}`}>{o.number}</Link><div className="small muted">{fmtDate(o.order_date)}{o.invoice_number && ` · счёт ${o.invoice_number}`}</div></td>
                  <td>{o.counterparty}<div className="small muted">договор {o.contract_number}</div></td>
                  <td>
                    <OrderBadge status={o.status} />
                    {o.exchange_error_code && <> <span className="badge bad">ошибка 1С</span></>}
                  </td>
                  <td className="hide-sm">{o.invoice_number ? <PaymentBadge status={o.payment_status} /> : <span className="muted small">—</span>}</td>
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
