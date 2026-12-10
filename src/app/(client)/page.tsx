import Link from 'next/link';
import { docLabel, Empty, OrderBadge, PaymentBadge } from '@/components/ui';
import { ACCOUNTING_DOC_KINDS } from '@/lib/labels';
import { fmtDate, fmtDateTime, fmtMoney, toCents } from '@/lib/money';
import { clientContext } from '@/lib/portal/context';

export default async function ClientHome() {
  const { user, sql, contract } = await clientContext();
  if (!contract) return null;
  const [bal] = await sql`select * from balances where tenant_id = ${user.tenant_id} and contract_id = ${contract.id}`;
  const orders = await sql`
    select number, order_date, status, payment_status, total, currency from orders
    where tenant_id = ${user.tenant_id} and counterparty_id = ${user.counterparty_id} and contract_id = ${contract.id}
    order by created_at desc limit 6`;
  const docs = await sql`
    select d.id, d.kind, d.number, d.doc_date, d.amount, d.currency, d.file_id, o.number as order_number
    from documents d left join orders o on o.id = d.order_id
    where d.tenant_id = ${user.tenant_id} and d.counterparty_id = ${user.counterparty_id} and d.deleted = false
      and d.kind in ${sql(ACCOUNTING_DOC_KINDS)}
    order by d.doc_date desc nulls last, d.created_at desc limit 6`;
  const [active] = await sql`
    select count(*)::int as n from orders
    where counterparty_id = ${user.counterparty_id} and status in ('submitted','needs_approval','confirmed','invoiced','shipped')`;

  const cur = contract.currency;
  const overdue = bal && toCents(String(bal.overdue)) > 0n;
  const limitLeft = contract.credit_limit !== null && bal
    ? toCents(contract.credit_limit) - toCents(String(bal.debt)) : null;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Здравствуйте, {user.full_name.split(' ')[0]}</h1>
          <p className="muted" style={{ margin: 0 }}>
            Договор {contract.number} · {cur}
            {contract.payment_delay_days > 0 && <> · отсрочка {contract.payment_delay_days} дн.</>}
            {contract.incoterms && <> · {contract.incoterms}</>}
          </p>
        </div>
        <Link href="/catalog" className="btn primary">Новый заказ</Link>
      </div>

      {overdue && (
        <div className="alert warn">
          Есть просроченная задолженность {fmtMoney(String(bal.overdue), cur)}. Новые заказы будут уходить менеджеру на согласование.
        </div>
      )}

      <div className="tiles">
        <div className="tile">
          <div className="label">Задолженность</div>
          <div className="value">{bal ? fmtMoney(String(bal.debt), cur) : '—'}</div>
          <div className="hint">{bal ? `по данным 1С на ${fmtDateTime(bal.as_of)}` : 'данных из 1С пока нет'}</div>
        </div>
        <div className={`tile ${overdue ? 'bad' : ''}`}>
          <div className="label">Просрочено</div>
          <div className="value">{bal ? fmtMoney(String(bal.overdue), cur) : '—'}</div>
        </div>
        <div className="tile">
          <div className="label">Аванс</div>
          <div className="value">{bal ? fmtMoney(String(bal.advance), cur) : '—'}</div>
        </div>
        <div className="tile">
          <div className="label">Свободный лимит</div>
          <div className="value">{limitLeft === null ? 'не задан' : fmtMoney(limitLeft, cur)}</div>
          {contract.credit_limit && <div className="hint">лимит {fmtMoney(contract.credit_limit, cur)}</div>}
        </div>
      </div>

      <div className="grid-2">
        <section className="card flush">
          <h2 className="row">Последние заказы <span className="spacer" /><Link href="/orders" className="small">все ({active.n} в работе)</Link></h2>
          {orders.length === 0 ? <Empty>Заказов пока нет. <Link href="/catalog">Откройте каталог</Link>.</Empty> : (
            <div className="table-wrap"><table className="data"><tbody>
              {orders.map((o) => (
                <tr key={o.number}>
                  <td><Link href={`/orders/${o.number}`}>{o.number}</Link><div className="small muted">{fmtDate(o.order_date)}</div></td>
                  <td><OrderBadge status={o.status} /></td>
                  <td className="hide-sm"><PaymentBadge status={o.payment_status} /></td>
                  <td className="num">{fmtMoney(String(o.total), o.currency)}</td>
                </tr>
              ))}
            </tbody></table></div>
          )}
        </section>
        <section className="card flush">
          <h2 className="row">Новые документы <span className="spacer" /><Link href="/finance/documents" className="small">все</Link></h2>
          {docs.length === 0 ? <Empty>Документы появятся после выставления счёта в 1С.</Empty> : (
            <div className="table-wrap"><table className="data"><tbody>
              {docs.map((d) => (
                <tr key={d.id}>
                  <td>{docLabel(d.kind)} № {d.number ?? '—'}<div className="small muted">{fmtDate(d.doc_date)}{d.order_number && <> · заказ {d.order_number}</>}</div></td>
                  <td className="num">{d.amount !== null ? fmtMoney(String(d.amount), d.currency) : ''}</td>
                  <td className="num">{d.file_id ? <a href={`/files/${d.file_id}`} target="_blank">PDF</a> : <span className="muted small">без файла</span>}</td>
                </tr>
              ))}
            </tbody></table></div>
          )}
        </section>
      </div>
    </div>
  );
}
