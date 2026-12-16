import Link from 'next/link';
import { Empty } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtDate, fmtDateTime, fmtMoney, toCents } from '@/lib/money';

/** Финансы: сальдо и оплаты из 1С по всем контрагентам. Хозяин данных — 1С, портал только показывает. */
export default async function ManagerFinancePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const onlyOverdue = sp.overdue === '1';
  const balances = await sql`
    select cp.id as counterparty_id, cp.name as counterparty, c.number, c.currency, c.credit_limit, c.payment_delay_days,
           b.debt, b.advance, b.overdue, b.as_of, b.contract_id
    from balances b
    join contracts c on c.id = b.contract_id
    join counterparties cp on cp.id = c.counterparty_id
    where b.tenant_id = ${user.tenant_id} and cp.deleted = false
      ${onlyOverdue ? sql`and b.overdue > 0` : sql``}
    order by (b.overdue > 0) desc, cp.name, c.number`;
  const payments = await sql`
    select p.pay_date, p.amount, p.currency, p.purpose, cp.id as counterparty_id, cp.name as counterparty, c.number as contract
    from payments p
    join contracts c on c.id = p.contract_id
    join counterparties cp on cp.id = p.counterparty_id
    where p.tenant_id = ${user.tenant_id} and p.deleted = false
    order by p.pay_date desc, p.updated_at desc limit 50`;

  // Итоги по валютам: суммируем только внутри одной валюты.
  const totals = new Map<string, { debt: bigint; overdue: bigint; advance: bigint }>();
  for (const b of balances) {
    const t = totals.get(b.currency) ?? { debt: 0n, overdue: 0n, advance: 0n };
    t.debt += toCents(b.debt); t.overdue += toCents(b.overdue); t.advance += toCents(b.advance);
    totals.set(b.currency, t);
  }

  return (
    <div className="stack">
      <div className="page-head">
        <div><h1>Финансы</h1><p className="muted" style={{ margin: 0 }}>Сальдо и оплаты приходят из 1С при обмене.</p></div>
        <div className="row">
          <Link className="btn small" href="/manager/finance/calendar">Платёжный календарь</Link>
          <Link className={`btn small ${onlyOverdue ? '' : 'primary'}`} href="/manager/finance">Все</Link>
          <Link className={`btn small ${onlyOverdue ? 'primary' : ''}`} href="/manager/finance?overdue=1">С просрочкой</Link>
        </div>
      </div>

      {totals.size > 0 && (
        <div className="tiles">
          {[...totals].map(([cur, t]) => (
            <div key={cur} className={`tile ${t.overdue > 0n ? 'warn' : ''}`}>
              <div className="label">Дебиторка, {cur}</div><div className="value">{fmtMoney(t.debt, cur)}</div>
              <div className="hint">просрочено {fmtMoney(t.overdue, cur)} · авансы {fmtMoney(t.advance, cur)}</div>
            </div>
          ))}
        </div>
      )}

      <section className="card flush">
        <h2>Сальдо по договорам</h2>
        {balances.length === 0 ? <Empty>{onlyOverdue ? 'Просрочки нет.' : 'Сальдо ещё не приходило из 1С.'}</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Контрагент</th><th>Договор</th><th className="num">Долг</th><th className="num">Просрочка</th><th className="num hide-sm">Аванс</th><th className="num hide-sm">Лимит</th><th className="hide-sm">На дату</th><th /></tr></thead>
            <tbody>
              {balances.map((b) => (
                <tr key={`${b.counterparty_id}-${b.number}`}>
                  <td><Link href={`/manager/sales/client/${b.counterparty_id}/documents`}>{b.counterparty}</Link></td>
                  <td>{b.number}<div className="small muted">{b.currency}{b.payment_delay_days ? ` · отсрочка ${b.payment_delay_days} дн.` : ''}</div></td>
                  <td className="num">{fmtMoney(String(b.debt), b.currency)}</td>
                  <td className="num" style={toCents(b.overdue) > 0n ? { color: 'var(--bad)', fontWeight: 600 } : undefined}>{fmtMoney(String(b.overdue), b.currency)}</td>
                  <td className="num hide-sm">{fmtMoney(String(b.advance), b.currency)}</td>
                  <td className="num hide-sm">{b.credit_limit == null ? '—' : fmtMoney(String(b.credit_limit), b.currency)}</td>
                  <td className="hide-sm small muted nowrap">{fmtDateTime(b.as_of)}</td>
                  <td><a className="small" href={`/act?contract=${b.contract_id}&cp=${b.counterparty_id}`}>Акт сверки</a></td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>

      <section className="card flush">
        <h2>Последние оплаты</h2>
        {payments.length === 0 ? <Empty>Оплат пока нет.</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Дата</th><th>Контрагент</th><th className="num">Сумма</th><th className="hide-sm">Назначение</th></tr></thead>
            <tbody>
              {payments.map((p, i) => (
                <tr key={i}>
                  <td className="nowrap">{fmtDate(p.pay_date)}</td>
                  <td><Link href={`/manager/sales/client/${p.counterparty_id}/documents`}>{p.counterparty}</Link><div className="small muted">договор {p.contract}</div></td>
                  <td className="num">{fmtMoney(String(p.amount), p.currency)}</td>
                  <td className="hide-sm small muted">{p.purpose}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>
    </div>
  );
}
