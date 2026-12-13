import Link from 'next/link';
import { PriceTable, TermsFields } from '@/components/AgreementForms';
import { Empty, OrderBadge } from '@/components/ui';
import { AGREEMENT_ACTION } from '@/lib/labels';
import { fmtDate, fmtDateTime, fmtMoney, fmtMoneyRound, fmtQty, todayKz } from '@/lib/money';
import { agreementState, type LoadedAgreement } from '@/lib/portal/agreements';
import { COMMIT_UNIT, KINDS, waitingFor } from '@/lib/portal/marketing';

const SCOPE: Record<string, string> = { sku: 'Товары', group: 'Группы товаров', all: 'Весь ассортимент' };

export function AgreementStateBadge({ a }: { a: Parameters<typeof agreementState>[0] }) {
  const s = agreementState(a);
  return <span className={`badge ${s.tone}`}>{s.label}</span>;
}

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Главная цифра соглашения для списка. */
function headline(a: Row) {
  if (a.kind === 'discount' || !a.kind) return `${fmtQty(String(a.value_pct))}%`;
  if (a.budget_kzt) return fmtMoneyRound(String(a.budget_kzt), 'KZT');
  return KINDS[a.kind]?.short ?? a.kind;
}

/** Список соглашений. base — путь раздела (/agreements или /manager/agreements). */
export function AgreementsTable({ rows, base, showCounterparty }: { rows: Row[]; base: string; showCounterparty?: boolean }) {
  if (rows.length === 0) return <Empty>Соглашений пока нет.</Empty>;
  return (
    <div className="table-wrap"><table className="data">
      <thead><tr>
        <th>Соглашение</th>
        {showCounterparty && <th>Контрагент</th>}
        <th>Вид</th>
        <th className="num">Условие</th>
        <th className="hide-sm">На что</th>
        <th>Период</th>
        <th>Состояние</th>
      </tr></thead>
      <tbody>
        {rows.map((a) => (
          <tr key={a.id}>
            <td className="nowrap"><Link href={`${base}/${encodeURIComponent(a.number)}`}>{a.number}</Link>
              {a.title && <div className="small muted">{a.title}</div>}</td>
            {showCounterparty && <td>{a.counterparty_name}</td>}
            <td className="small">{KINDS[a.kind ?? 'discount']?.short}</td>
            <td className="num nowrap"><strong>{headline(a)}</strong></td>
            <td className="hide-sm">{a.scope === 'all' ? 'Весь ассортимент' : (a.items ?? '—')}<div className="small muted">{SCOPE[a.scope]}</div></td>
            <td className="nowrap">{fmtDate(a.valid_from)} — {fmtDate(a.valid_to)}</td>
            <td><AgreementStateBadge a={a as never} /></td>
          </tr>
        ))}
      </tbody>
    </table></div>
  );
}

type Actions = {
  accept: (f: FormData) => Promise<void>;
  reject: (f: FormData) => Promise<void>;
  counter: (f: FormData) => Promise<void>;
  cancel: (f: FormData) => Promise<void>;
  comment: (f: FormData) => Promise<void>;
  report?: (f: FormData) => Promise<void>;
  decide?: (f: FormData) => Promise<void>;
};

function Bar({ value, mark }: { value: number; mark?: number }) {
  return (
    <div className="progress" aria-hidden>
      <span style={{ width: `${Math.min(100, Math.round(value * 100))}%` }} />
      {mark !== undefined && <i style={{ left: `${Math.min(100, Math.round(mark * 100))}%` }} />}
    </div>
  );
}

/** Карточка соглашения. side — кто смотрит: клиент или фабрика; от этого зависят доступные действия. */
export function AgreementView({ data, orderBase, side, actions, reportForm }: {
  data: LoadedAgreement; orderBase: string; side: 'client' | 'factory'; actions: Actions; reportForm?: React.ReactNode;
}) {
  const { agreement: a, items, contracts, messages, orders, progress, budget, reports } = data;
  const kind = a.kind ?? 'discount';
  const m = KINDS[kind];
  const turn = waitingFor(a);
  const myTurn = turn === side;
  const open = ['sent', 'counter', 'accepted_one'].includes(a.status);
  const active = a.status === 'agreed' && !a.cancelled_from;
  const priceMap = new Map(items.filter((i) => i.product_id && i.price).map((i) => [i.product_id as string, String(i.price)]));
  const cur = contracts[0]?.currency ?? 'KZT';

  return (
    <>
      {open && (
        <div className={`alert ${myTurn ? 'warn' : 'info'}`}>
          {myTurn
            ? <><strong>Ждёт вашего решения.</strong> Примите условия, предложите свои или отклоните.</>
            : <>Ждёт решения {turn === 'client' ? 'клиента' : 'фабрики'}. Вы согласились с текущими условиями.</>}
        </div>
      )}
      <div className="tiles">
        <div className="tile"><div className="label">{m.label}</div>
          <div className="value">{m.pct ? `${fmtQty(String(a.value_pct))}%` : a.budget_kzt ? fmtMoneyRound(String(a.budget_kzt), 'KZT') : `${items.length} поз.`}</div>
          <div className="hint">{m.pct ? 'от цены по договору' : a.budget_kzt ? 'бюджет' : 'спеццены'}</div></div>
        <div className="tile"><div className="label">Период</div><div className="value" style={{ fontSize: 18 }}>{fmtDate(a.valid_from)} — {fmtDate(a.valid_to)}</div>
          {a.cancelled_from && <div className="hint">отменено с {fmtDate(a.cancelled_from)}</div>}</div>
        <div className="tile"><div className="label">Согласовано</div>
          <div className="small">клиент: {a.client_accepted_at ? fmtDateTime(a.client_accepted_at) : '—'}</div>
          <div className="small">фабрика: {a.factory_accepted_at ? fmtDateTime(a.factory_accepted_at) : '—'}</div>
          <div className="hint">инициатор: {a.initiator === 'client' ? 'клиент' : 'фабрика'}</div></div>
        {a.units_per_outlet && (
          <div className="tile"><div className="label">Семплинг</div><div className="value" style={{ fontSize: 18 }}>{a.units_per_outlet} ед. × {a.outlets} точек</div>
            <div className="hint">{fmtQty(a.units_per_outlet * a.outlets)} ед. всего</div></div>
        )}
      </div>
      {a.description && <section className="card"><h2>Условия</h2><p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{a.description}</p></section>}

      <div className="grid-2">
        {progress && (
          <section className="card stack" style={{ gap: 8 }}>
            <h2 style={{ margin: 0 }}>Обязательство клиента по объёму</h2>
            <div><strong>{fmtQty(Math.round(progress.done * 10) / 10)}</strong> из {fmtQty(progress.target)} {COMMIT_UNIT[progress.unit]} · {Math.round(progress.pct * 100)}%</div>
            <Bar value={progress.pct} mark={progress.timePct} />
            <div className="small muted">Прошло {Math.round(progress.timePct * 100)}% периода (метка). Источник: {progress.source}.
              {progress.pct < progress.timePct && progress.timePct >= 0.1 && a.status === 'agreed' && <> <span className="badge warn">отстаёт от графика</span></>}</div>
          </section>
        )}
        {budget && (
          <section className="card stack" style={{ gap: 8 }}>
            <h2 style={{ margin: 0 }}>Бюджет</h2>
            <div>Принято к компенсации <strong>{fmtMoneyRound(budget.accepted.toFixed(2), 'KZT')}</strong> из {fmtMoneyRound(budget.budget.toFixed(2), 'KZT')}</div>
            <Bar value={budget.budget ? (budget.accepted + budget.pending) / budget.budget : 0} />
            <div className="small muted">На проверке {fmtMoneyRound(budget.pending.toFixed(2), 'KZT')} · свободно {fmtMoneyRound(budget.free.toFixed(2), 'KZT')}. Сверх бюджета компенсация не принимается.</div>
          </section>
        )}
      </div>

      <div className="grid-2">
        <section className="card flush">
          <h2>{m.prices ? (kind === 'promo_price' ? 'Акционные цены для точек' : 'Спеццены') : 'На что действует'}</h2>
          {a.scope === 'all' ? <Empty>Весь ассортимент{m.pct ? ' по договору' : ''}.</Empty> : items.length === 0 ? <Empty>Позиции не указаны.</Empty> : (
            <div className="table-wrap"><table className="data"><tbody>
              {items.map((i) => (
                <tr key={i.id}>
                  {i.name
                    ? <td>{i.name}<div className="small muted">{i.sku ? `арт. ${i.sku}` : 'товар'}</div></td>
                    : <td>Группа «{i.group_name ?? i.group_guid_1c}»<div className="small muted">{i.group_size ? `${i.group_size} товаров в каталоге` : 'группа товаров'}</div></td>}
                  {i.price && <td className="num"><strong>{fmtMoney(String(i.price), cur)}</strong></td>}
                </tr>
              ))}
            </tbody></table></div>
          )}
          {contracts.length > 0 && <p className="small muted" style={{ margin: '12px 16px' }}>Договоры: {contracts.map((c) => `${c.number} (${c.currency})`).join(', ')}</p>}
        </section>

        {(m.pct || m.prices) && kind !== 'promo_price' ? (
          <section className="card flush">
            <h2>Применено в заказах</h2>
            {orders.length === 0 ? <Empty>Заказов по этому соглашению пока нет.</Empty> : (
              <div className="table-wrap"><table className="data">
                <thead><tr><th>Заказ</th><th>Статус</th><th className="num">Выгода клиента</th></tr></thead>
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
        ) : (
          <section className="card flush">
            <h2>Отчёты об исполнении</h2>
            {reports.length === 0 ? <Empty>{a.status === 'agreed' ? 'Отчётов пока нет.' : 'Отчёты — после согласования.'}</Empty> : (
              <div className="table-wrap"><table className="data"><tbody>
                {reports.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <strong>{fmtMoney(String(r.amount_kzt), 'KZT')}</strong>{' '}
                      <span className={`badge ${r.status === 'accepted' ? 'ok' : r.status === 'rejected' ? 'bad' : 'warn'}`}>{{ submitted: 'на проверке', accepted: 'принят', rejected: 'отклонён' }[r.status as string]}</span>
                      <div className="small muted">{fmtDateTime(r.created_at)} · {r.author}</div>
                      {r.comment && <div className="small">{r.comment}</div>}
                      <div className="small">{r.files.map((f: Row) => <a key={f.id} href={`/files/${f.id}`} target="_blank" style={{ marginRight: 10 }}>{f.name}</a>)}</div>
                      {r.decision && <div className="small muted">Решение: {r.decision}</div>}
                      {side === 'factory' && r.status === 'submitted' && actions.decide && (
                        <form action={actions.decide} className="row" style={{ marginTop: 6 }}>
                          <input type="hidden" name="number" value={a.number} />
                          <input type="hidden" name="report_id" value={r.id} />
                          <input name="decision" placeholder="Комментарий (для отклонения — обязательно)" maxLength={500} style={{ flex: 1, minWidth: 200 }} />
                          <button className="btn small primary" name="accept" value="1">Принять</button>
                          <button className="btn small danger" name="accept" value="0">Отклонить</button>
                        </form>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody></table></div>
            )}
            {reportForm}
          </section>
        )}
      </div>

      {(myTurn || (open && a.initiator === side) || (active && side === 'factory')) && (
        <section className="card stack" style={{ gap: 14 }}>
          <h2 style={{ margin: 0 }}>Решение</h2>
          {myTurn && (
            <div className="grid-2">
              <form action={actions.accept} className="stack" style={{ gap: 8 }}>
                <input type="hidden" name="number" value={a.number} />
                <label className="field">Комментарий (необязательно)<input name="comment" maxLength={1000} /></label>
                <div><button className="btn primary">Принять условия</button></div>
              </form>
              <form action={actions.reject} className="stack" style={{ gap: 8 }}>
                <input type="hidden" name="number" value={a.number} />
                <label className="field">Причина отказа<input name="comment" required maxLength={1000} /></label>
                <div><button className="btn danger">Отклонить</button></div>
              </form>
            </div>
          )}
          {myTurn && (
            <details>
              <summary>Предложить свои условия</summary>
              <form action={actions.counter} className="stack" style={{ gap: 10, marginTop: 10 }}>
                <input type="hidden" name="number" value={a.number} />
                <TermsFields kind={kind} a={a} />
                {m.prices && <PriceTable kind={kind} currency={cur}
                  products={items.filter((i) => i.product_id).map((i) => ({ id: i.product_id, name: i.name, sku: i.sku, base_price: null }))}
                  values={priceMap} />}
                <label className="field">Комментарий<input name="comment" maxLength={1000} /></label>
                <div><button className="btn">Отправить встречное предложение</button></div>
              </form>
            </details>
          )}
          {open && a.initiator === side && (
            <form action={actions.cancel} className="row">
              <input type="hidden" name="number" value={a.number} />
              <input name="comment" placeholder="Причина (необязательно)" maxLength={500} style={{ flex: 1, minWidth: 220 }} />
              <button className="btn danger">Отозвать предложение</button>
            </form>
          )}
          {active && side === 'factory' && (
            <form action={actions.cancel} className="row">
              <input type="hidden" name="number" value={a.number} />
              <label className="field">Отменить с<input type="date" name="from" min={todayKz()} defaultValue={todayKz()} /></label>
              <input name="comment" required placeholder="Причина отмены" maxLength={500} style={{ flex: 1, minWidth: 220 }} />
              <button className="btn danger">Отменить соглашение</button>
            </form>
          )}
        </section>
      )}

      <section className="card flush">
        <h2>История согласования</h2>
        {messages.length === 0 ? <Empty>Записей нет.</Empty> : (
          <div className="table-wrap"><table className="data"><tbody>
            {messages.map((msg) => (
              <tr key={msg.id}>
                <td className="nowrap small muted">{fmtDateTime(msg.created_at)}</td>
                <td>{AGREEMENT_ACTION[msg.action] ?? msg.action}{msg.full_name && <span className="muted"> · {msg.full_name}</span>}
                  {(msg.proposed_pct || msg.proposed_from) && (
                    <div className="small">{[msg.proposed_pct && `${fmtQty(String(msg.proposed_pct))}%`, msg.proposed_from && `${fmtDate(msg.proposed_from)} — ${fmtDate(msg.proposed_to)}`].filter(Boolean).join(' · ')}</div>
                  )}
                  {msg.body && <div className="small muted">{msg.body}</div>}
                </td>
              </tr>
            ))}
          </tbody></table></div>
        )}
        <form action={actions.comment} className="row" style={{ padding: 16, borderTop: '1px solid var(--line)' }}>
          <input type="hidden" name="number" value={a.number} />
          <input name="comment" required maxLength={1000} placeholder="Комментарий или вопрос другой стороне" style={{ flex: 1, minWidth: 240 }} />
          <button className="btn">Написать</button>
        </form>
      </section>
    </>
  );
}
