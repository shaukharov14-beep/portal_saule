import { Empty } from '@/components/ui';
import { fmtDate, fmtDateTime, fmtMoney, toCents } from '@/lib/money';
import { clientContext } from '@/lib/portal/context';
import { DUE_LABEL, DUE_TONE, paymentSchedule } from '@/lib/portal/reminders';

export default async function FinancePage() {
  const { user, sql, contracts } = await clientContext();
  const balances = await sql`
    select b.* from balances b join contracts c on c.id = b.contract_id
    where b.tenant_id = ${user.tenant_id} and c.counterparty_id = ${user.counterparty_id}`;
  const byContract = new Map(balances.map((b) => [b.contract_id as string, b]));
  const payments = await sql`
    select p.pay_date, p.amount, p.currency, p.purpose, c.number as contract_number, o.number as order_number
    from payments p
    join contracts c on c.id = p.contract_id
    left join orders o on o.tenant_id = p.tenant_id and o.invoice_guid_1c = p.invoice_guid_1c
    where p.tenant_id = ${user.tenant_id} and p.counterparty_id = ${user.counterparty_id} and p.deleted = false
    order by p.pay_date desc limit 100`;
  const { items: dues } = await paymentSchedule(sql, user.tenant_id, user.counterparty_id);
  const soon = dues.filter((d) => d.days <= 14);

  return (
    <div className="stack">
      {soon.length > 0 && (
        <div className="card flush">
          <h2>Ближайшие оплаты</h2>
          <p className="small muted" style={{ padding: '0 20px', margin: '-6px 0 8px' }}>
            Срок — дата отгрузки плюс отсрочка по договору. Расчёт по сальдо 1С: оплаты гасят самые старые отгрузки. Точная сверка — в акте сверки.
          </p>
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Отгрузка</th><th>Договор</th><th>Оплатить до</th><th className="num">Сумма</th><th></th></tr></thead>
            <tbody>
              {soon.map((d) => (
                <tr key={d.document_id}>
                  <td>{d.number ?? ''} от {fmtDate(d.doc_date)}</td>
                  <td className="small">{d.contract}</td>
                  <td>{fmtDate(d.due_date)}</td>
                  <td className="num">{fmtMoney(d.open, d.currency)}</td>
                  <td><span className={`badge ${DUE_TONE[d.status]}`}>{DUE_LABEL[d.status]}</span></td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </div>
      )}
      <div className="card flush">
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
          <h2>Сальдо по договорам <span className="small muted" style={{ fontWeight: 400 }}>· каждый договор в своей валюте</span></h2>
          <a className="btn" href="/act" style={{ marginRight: 16 }}>Акт сверки</a>
        </div>
        <div className="table-wrap"><table className="data">
          <thead><tr><th>Договор</th><th className="num">Задолженность</th><th className="num">Просрочено</th><th className="num">Аванс</th><th className="num hide-sm">Кредитный лимит</th><th className="hide-sm">На дату</th></tr></thead>
          <tbody>
            {contracts.map((c) => {
              const b = byContract.get(c.id);
              const overdue = b && toCents(String(b.overdue)) > 0n;
              return (
                <tr key={c.id}>
                  <td>{c.number}<div className="small muted">{c.currency}{c.payment_delay_days > 0 && ` · отсрочка ${c.payment_delay_days} дн.`}</div></td>
                  <td className="num">{b ? fmtMoney(String(b.debt), c.currency) : '—'}</td>
                  <td className="num" style={overdue ? { color: 'var(--bad)', fontWeight: 600 } : undefined}>{b ? fmtMoney(String(b.overdue), c.currency) : '—'}</td>
                  <td className="num">{b ? fmtMoney(String(b.advance), c.currency) : '—'}</td>
                  <td className="num hide-sm">{c.credit_limit ? fmtMoney(c.credit_limit, c.currency) : 'не задан'}</td>
                  <td className="hide-sm small muted">{b ? fmtDateTime(b.as_of) : 'нет данных'}</td>
                </tr>
              );
            })}
          </tbody>
        </table></div>
      </div>

      <section className="card flush">
        <h2>Оплаты</h2>
        {payments.length === 0 ? <Empty>Оплат пока нет.</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Дата</th><th>Договор</th><th className="hide-sm">Заказ</th><th className="hide-sm">Назначение</th><th className="num">Сумма</th></tr></thead>
            <tbody>
              {payments.map((p, i) => (
                <tr key={i}>
                  <td className="nowrap">{fmtDate(p.pay_date)}</td>
                  <td>{p.contract_number}</td>
                  <td className="hide-sm">{p.order_number ?? '—'}</td>
                  <td className="hide-sm small muted">{p.purpose ?? ''}</td>
                  <td className="num">{fmtMoney(String(p.amount), p.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>
    </div>
  );
}
