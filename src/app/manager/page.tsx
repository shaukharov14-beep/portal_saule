import Link from 'next/link';
import { Empty, OrderBadge } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtDateTime, fmtMoney } from '@/lib/money';

export default async function ManagerHome() {
  const user = await requireManager();
  const sql = db();
  const waiting = await sql`
    select o.number, o.status, o.total, o.currency, o.created_at, o.approval_reason, cp.name as counterparty
    from orders o join counterparties cp on cp.id = o.counterparty_id
    where o.tenant_id = ${user.tenant_id} and o.status in ('submitted','needs_approval')
    order by o.created_at limit 50`;
  const errors = await sql`
    select o.number, o.exchange_error_code, o.exchange_error_message, cp.name as counterparty
    from orders o join counterparties cp on cp.id = o.counterparty_id
    where o.tenant_id = ${user.tenant_id} and o.status = 'confirmed' and o.exchange_error_code is not null
    order by o.updated_at desc limit 20`;
  const [queue] = await sql`
    select count(*)::int as n, min(confirmed_at) as oldest from orders
    where tenant_id = ${user.tenant_id} and status = 'confirmed' and invoice_guid_1c is null and exchange_error_code is null`;
  const [last] = await sql`select max(created_at) as at from exchange_log where tenant_id = ${user.tenant_id}`;
  const [overdue] = await sql`
    select count(*)::int as n from balances where tenant_id = ${user.tenant_id} and overdue > 0`;

  const stale = !last.at || Date.now() - new Date(last.at).getTime() > 15 * 60_000;
  const queueStuck = queue.n > 0 && queue.oldest && Date.now() - new Date(queue.oldest).getTime() > 10 * 60_000;

  return (
    <div className="stack">
      <div className="page-head"><h1>Дашборд</h1></div>
      <div className="tiles">
        <div className={`tile ${waiting.length ? 'warn' : ''}`}>
          <div className="label">Ждут подтверждения</div><div className="value">{waiting.length}</div>
          <div className="hint">из них на согласовании: {waiting.filter((w) => w.status === 'needs_approval').length}</div>
        </div>
        <div className={`tile ${queueStuck ? 'warn' : ''}`}>
          <div className="label">В очереди в 1С</div><div className="value">{queue.n}</div>
          <div className="hint">{queue.oldest ? `старший подтверждён ${fmtDateTime(queue.oldest)}` : 'очередь пуста'}</div>
        </div>
        <div className={`tile ${errors.length ? 'bad' : ''}`}>
          <div className="label">Ошибки обмена</div><div className="value">{errors.length}</div>
        </div>
        <div className={`tile ${stale ? 'warn' : ''}`}>
          <div className="label">Последний обмен с 1С</div>
          <div className="value" style={{ fontSize: 17 }}>{last.at ? fmtDateTime(last.at) : 'ещё не было'}</div>
          <div className="hint">{stale ? 'дольше 15 минут — проверьте регламентное задание' : 'норма: каждые 2 минуты'}</div>
        </div>
        <div className="tile">
          <div className="label">Контрагенты с просрочкой</div><div className="value">{overdue.n}</div>
        </div>
      </div>

      <section className="card flush">
        <h2>Ждут подтверждения</h2>
        {waiting.length === 0 ? <Empty>Все заказы обработаны.</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Заказ</th><th>Контрагент</th><th>Статус</th><th className="num">Сумма</th></tr></thead>
            <tbody>
              {waiting.map((o) => (
                <tr key={o.number}>
                  <td><Link href={`/manager/orders/${o.number}`}>{o.number}</Link><div className="small muted">{fmtDateTime(o.created_at)}</div></td>
                  <td>{o.counterparty}{o.approval_reason && <div className="small" style={{ color: 'var(--warn)' }}>{o.approval_reason}</div>}</td>
                  <td><OrderBadge status={o.status} /></td>
                  <td className="num">{fmtMoney(String(o.total), o.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>

      {errors.length > 0 && (
        <section className="card flush">
          <h2>Ошибки 1С по заказам</h2>
          <div className="table-wrap"><table className="data"><tbody>
            {errors.map((o) => (
              <tr key={o.number}>
                <td><Link href={`/manager/orders/${o.number}`}>{o.number}</Link><div className="small muted">{o.counterparty}</div></td>
                <td><span className="badge bad">{o.exchange_error_code}</span> <span className="small">{o.exchange_error_message}</span></td>
              </tr>
            ))}
          </tbody></table></div>
        </section>
      )}
    </div>
  );
}
