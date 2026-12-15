import Link from 'next/link';
import { onecRetryCounterparty } from '@/app/actions/crm';
import { Empty } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtDateTime } from '@/lib/money';

export default async function ExchangePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const onlyErrors = sp.all !== '1';
  const failedOrders = await sql`
    select o.number, o.exchange_error_code, o.exchange_error_message, o.exchange_attempts, o.updated_at, cp.name as counterparty
    from orders o join counterparties cp on cp.id = o.counterparty_id
    where o.tenant_id = ${user.tenant_id} and o.status = 'confirmed' and o.exchange_error_code is not null
    order by o.updated_at desc`;
  const newClients = await sql`
    select id, name, client_since, onec_error from counterparties
    where tenant_id = ${user.tenant_id} and guid_1c is null and client_since is not null and not deleted
    order by client_since`;
  const log = await sql`
    select created_at, direction, endpoint, object_guid, result, error_code, message from exchange_log
    where tenant_id = ${user.tenant_id} ${onlyErrors ? sql`and result = 'error'` : sql``}
    order by created_at desc limit 200`;
  const stats = await sql`
    select endpoint, max(created_at) as last_at,
           count(*) filter (where result = 'error' and created_at > now() - interval '24 hours')::int as errors_24h
    from exchange_log where tenant_id = ${user.tenant_id}
    group by endpoint order by endpoint`;

  return (
    <div className="stack">
      <div className="page-head">
        <div><h1>Обмен с 1С</h1><p className="muted" style={{ margin: 0 }}>1С сама обращается к порталу каждые 2 минуты. Здесь — что пришло и что не прошло.</p></div>
        <div className="row">
          <Link href="/manager/manual/setup" className="btn small">Подключение клиента: цены и договор</Link>
          <Link href="/manager/manual" className="btn small">1С вручную</Link>
        </div>
      </div>

      <section className="card flush">
        <h2>Заказы, которые 1С не смогла принять</h2>
        {failedOrders.length === 0 ? <Empty>Нет.</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Заказ</th><th>Ошибка</th><th className="hide-sm">Когда</th></tr></thead>
            <tbody>
              {failedOrders.map((o) => (
                <tr key={o.number}>
                  <td><Link href={`/manager/orders/${o.number}`}>{o.number}</Link><div className="small muted">{o.counterparty}</div></td>
                  <td><span className="badge bad">{o.exchange_error_code}</span> {o.exchange_error_message}<div className="small muted">попыток: {o.exchange_attempts}. Исправьте причину в 1С или на портале и нажмите «Повторить» в заказе.</div></td>
                  <td className="hide-sm small muted nowrap">{fmtDateTime(o.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>

      <section className="card flush">
        <h2>Новые клиенты портала → 1С</h2>
        {newClients.length === 0 ? <Empty>Все клиенты уже есть в 1С.</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Клиент</th><th>Состояние</th><th className="hide-sm">Клиент с</th></tr></thead>
            <tbody>
              {newClients.map((c) => (
                <tr key={c.id}>
                  <td><Link href={`/manager/sales/client/${c.id}/documents`}>{c.name}</Link></td>
                  <td>{c.onec_error ? (
                    <form action={onecRetryCounterparty} className="row" style={{ gap: 8 }}>
                      <span className="badge bad">ошибка</span> {c.onec_error}
                      <input type="hidden" name="counterparty_id" value={c.id} />
                      <input type="hidden" name="back" value="exchange" />
                      <button className="btn small">Повторить</button>
                    </form>
                  ) : <span className="badge warn">ждёт обмена: 1С создаст контрагента и договор</span>}</td>
                  <td className="hide-sm small muted nowrap">{fmtDateTime(c.client_since)}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>

      <section className="card flush">
        <h2>По видам данных</h2>
        {stats.length === 0 ? <Empty>1С ещё ни разу не обращалась к порталу.</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Адрес</th><th>Последний раз</th><th className="num">Ошибок за сутки</th></tr></thead>
            <tbody>
              {stats.map((s) => (
                <tr key={s.endpoint}>
                  <td><code>{s.endpoint}</code></td>
                  <td>{fmtDateTime(s.last_at)}</td>
                  <td className="num">{s.errors_24h > 0 ? <span className="badge bad">{s.errors_24h}</span> : '0'}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>

      <section className="card flush">
        <h2 className="row">
          Журнал {onlyErrors ? '(только ошибки)' : ''}
          <span className="spacer" />
          <Link href={onlyErrors ? '/manager/exchange?all=1' : '/manager/exchange'} className="small">{onlyErrors ? 'показать всё' : 'только ошибки'}</Link>
        </h2>
        {log.length === 0 ? <Empty>Записей нет.</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Время</th><th>Адрес</th><th>Объект</th><th>Результат</th></tr></thead>
            <tbody>
              {log.map((l, i) => (
                <tr key={i}>
                  <td className="small nowrap">{fmtDateTime(l.created_at)}</td>
                  <td><code className="small">{l.endpoint}</code></td>
                  <td className="small muted">{l.object_guid ?? ''}</td>
                  <td className="small">
                    {l.result === 'ok' ? <span className="badge ok">ok</span> : <span className="badge bad">{l.error_code}</span>} {l.message}
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>
    </div>
  );
}
