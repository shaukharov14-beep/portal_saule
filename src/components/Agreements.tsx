import Link from 'next/link';
import { Empty, OrderBadge } from '@/components/ui';
import { AGREEMENT_ACTION, AGREEMENT_STATUS } from '@/lib/labels';
import { fmtDate, fmtDateTime, fmtMoney, fmtQty } from '@/lib/money';
import { agreementState, type LoadedAgreement } from '@/lib/portal/agreements';

const SCOPE: Record<string, string> = { sku: 'Товары', group: 'Группы товаров', all: 'Весь ассортимент' };

export function AgreementStateBadge({ a }: { a: Parameters<typeof agreementState>[0] }) {
  const s = agreementState(a);
  return <span className={`badge ${s.tone}`}>{s.label}</span>;
}

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Список соглашений. base — путь раздела (/agreements или /manager/agreements). */
export function AgreementsTable({ rows, base, showCounterparty }: { rows: Row[]; base: string; showCounterparty?: boolean }) {
  if (rows.length === 0) return <Empty>Соглашений о скидках пока нет.</Empty>;
  return (
    <div className="table-wrap"><table className="data">
      <thead><tr>
        <th>Соглашение</th>
        {showCounterparty && <th>Контрагент</th>}
        <th className="num">Скидка</th>
        <th>На что</th>
        <th>Период</th>
        <th className="hide-sm">Договоры</th>
        <th>Состояние</th>
      </tr></thead>
      <tbody>
        {rows.map((a) => (
          <tr key={a.id}>
            <td className="nowrap"><Link href={`${base}/${encodeURIComponent(a.number)}`}>{a.number}</Link></td>
            {showCounterparty && <td>{a.counterparty_name}</td>}
            <td className="num nowrap"><strong>{fmtQty(String(a.value_pct))}%</strong></td>
            <td>{a.scope === 'all' ? 'Весь ассортимент' : (a.items ?? '—')}<div className="small muted">{SCOPE[a.scope]}</div></td>
            <td className="nowrap">{fmtDate(a.valid_from)} — {fmtDate(a.valid_to)}</td>
            <td className="hide-sm small muted">{a.contracts ?? '—'}</td>
            <td><AgreementStateBadge a={a as never} /></td>
          </tr>
        ))}
      </tbody>
    </table></div>
  );
}

/** Карточка соглашения. orderBase — путь к заказам (/orders или /manager/orders). */
export function AgreementView({ data, orderBase }: { data: LoadedAgreement; orderBase: string }) {
  const { agreement: a, items, contracts, messages, orders } = data;
  return (
    <>
      <div className="tiles">
        <div className="tile"><div className="label">Скидка</div><div className="value">{fmtQty(String(a.value_pct))}%</div><div className="hint">от цены по договору</div></div>
        <div className="tile"><div className="label">Период</div><div className="value" style={{ fontSize: 18 }}>{fmtDate(a.valid_from)} — {fmtDate(a.valid_to)}</div>
          {a.cancelled_from && <div className="hint">отменено с {fmtDate(a.cancelled_from)}</div>}</div>
        <div className="tile"><div className="label">Статус</div><div className="value" style={{ fontSize: 18 }}>{AGREEMENT_STATUS[a.status] ?? a.status}</div>
          <div className="hint">инициатор: {a.initiator === 'client' ? 'контрагент' : 'фабрика'}</div></div>
        <div className="tile"><div className="label">Согласовано</div>
          <div className="small">контрагент: {a.client_accepted_at ? fmtDateTime(a.client_accepted_at) : '—'}</div>
          <div className="small">фабрика: {a.factory_accepted_at ? fmtDateTime(a.factory_accepted_at) : '—'}</div></div>
      </div>

      <div className="grid-2">
        <section className="card flush">
          <h2>На что действует</h2>
          {a.scope === 'all' ? <Empty>Весь ассортимент по договору.</Empty> : items.length === 0 ? <Empty>Позиции не указаны.</Empty> : (
            <div className="table-wrap"><table className="data"><tbody>
              {items.map((i) => (
                <tr key={i.id}>
                  {i.name
                    ? <td>{i.name}<div className="small muted">{i.sku ? `арт. ${i.sku}` : 'товар'}</div></td>
                    : <td>Группа «{i.group_name ?? i.group_guid_1c}»<div className="small muted">{i.group_size ? `${i.group_size} товаров в каталоге` : 'группа товаров'}</div></td>}
                </tr>
              ))}
            </tbody></table></div>
          )}
          <p className="small muted" style={{ margin: '12px 16px' }}>
            Договоры: {contracts.length ? contracts.map((c) => `${c.number} (${c.currency})`).join(', ') : '—'}
          </p>
        </section>

        <section className="card flush">
          <h2>Применено в заказах</h2>
          {orders.length === 0 ? <Empty>Заказов по этому соглашению пока нет.</Empty> : (
            <div className="table-wrap"><table className="data">
              <thead><tr><th>Заказ</th><th>Статус</th><th className="num">Сумма скидки</th></tr></thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.number}>
                    <td><Link href={`${orderBase}/${o.number}`}>{o.number}</Link><div className="small muted">{fmtDate(o.order_date)}</div></td>
                    <td><OrderBadge status={o.status} /></td>
                    <td className="num">{fmtMoney(String(o.saved), o.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
        </section>
      </div>

      <section className="card flush">
        <h2>История согласования</h2>
        {messages.length === 0 ? <Empty>Записей нет.</Empty> : (
          <div className="table-wrap"><table className="data"><tbody>
            {messages.map((m) => (
              <tr key={m.id}>
                <td className="nowrap small muted">{fmtDateTime(m.created_at)}</td>
                <td>{AGREEMENT_ACTION[m.action] ?? m.action}{m.full_name && <span className="muted"> · {m.full_name}</span>}
                  {(m.proposed_pct || m.proposed_from) && (
                    <div className="small">{m.proposed_pct && `${fmtQty(String(m.proposed_pct))}%`}{m.proposed_from && ` · ${fmtDate(m.proposed_from)} — ${fmtDate(m.proposed_to)}`}</div>
                  )}
                  {m.body && <div className="small muted">{m.body}</div>}
                </td>
              </tr>
            ))}
          </tbody></table></div>
        )}
      </section>
    </>
  );
}
