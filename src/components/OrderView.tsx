import Link from 'next/link';
import { docLabel, OrderBadge, PaymentBadge } from '@/components/ui';
import { ORDER_STATUS } from '@/lib/labels';
import { fmtDate, fmtDateTime, fmtMoney, fmtQty } from '@/lib/money';
import type { LoadedOrder } from '@/lib/portal/queries';
import { boxesLabel, fmtKg, fmtM3, totalsOf } from '@/lib/portal/packaging';
import { receiptLabel } from '@/lib/portal/orderflow';

const BASIS: Record<string, string> = { budget: 'подбор по сумме/тоннажу', stock: 'по остаткам клиента' };

function actorLabel(actor: string, name: string | null, forManager: boolean) {
  if (actor === '1c') return '1С';
  if (actor === 'system') return 'Портал';
  if (actor.startsWith('client:')) return name ?? 'Контрагент';
  return forManager ? (name ?? 'Менеджер') : 'Менеджер КФ «Сауле»';
}

export function OrderView({ data, forManager = false, actions, children }: {
  data: LoadedOrder; forManager?: boolean; actions?: React.ReactNode; children?: React.ReactNode;
}) {
  const { order: o, lines, history, documents } = data;
  const cur = o.currency;
  const t = totalsOf(lines.map((l) => ({ qty: String(l.qty), pack: l as never })));
  const receipt = receiptLabel(o.receipt_status);
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Заказ {o.number}</h1>
          <div className="row">
            <OrderBadge status={o.status} />
            {['invoiced', 'shipped', 'closed'].includes(o.status) && <PaymentBadge status={o.payment_status} />}
            {receipt && <span className={`badge ${receipt.tone}`}>{receipt.text}</span>}
            <span className="muted small">от {fmtDate(o.order_date)} · договор {o.contract_number}{forManager && <> · {o.counterparty_name}</>}</span>
          </div>
        </div>
        <div className="row">
          <a href={`/spec/${encodeURIComponent(o.number)}`} target="_blank" className="btn">Спецификация заказа</a>
          {actions}
        </div>
      </div>

      {o.status === 'needs_approval' && o.approval_reason && (
        <div className="alert warn"><strong>Требует согласования.</strong> {o.approval_reason}</div>
      )}
      {forManager && o.exchange_error_code && (
        <div className="alert bad"><strong>Ошибка 1С [{o.exchange_error_code}]:</strong> {o.exchange_error_message} (попыток: {o.exchange_attempts})</div>
      )}

      <div className="grid-2">
        <section className="card">
          <h2>Сводка</h2>
          <dl className="dl">
            <dt>Сумма заказа</dt><dd className="nowrap"><strong>{fmtMoney(String(o.total), cur)}</strong></dd>
            <dt>Вес / объём</dt><dd>{fmtKg(t.kg)}{t.m3 > 0 && ` · ${fmtM3(t.m3)}`}{t.boxes > 0 && ` · ${Math.round(t.boxes * 10) / 10} кор.`}{t.pallets > 0 && t.noPallet === 0 && ` · ≈ ${Math.round(t.pallets * 100) / 100} пал.`}</dd>
            <dt>Дата готовности</dt><dd>{o.ready_date ? <strong>{fmtDate(o.ready_date)}</strong> : <span className="muted">укажет менеджер при подтверждении</span>}</dd>
            <dt>Получение</dt><dd>{o.delivery_method === 'pickup' ? 'Самовывоз с завода' : 'Доставка по договору'}</dd>
            {BASIS[o.basis] && <><dt>Как собран</dt><dd>{BASIS[o.basis]}</dd></>}
            {o.invoice_number && <><dt>Счёт 1С</dt><dd>№ {o.invoice_number} от {fmtDate(o.invoice_date)} на {fmtMoney(String(o.invoice_amount), cur)}</dd></>}
            {o.invoice_number && <><dt>Оплачено</dt><dd>{fmtMoney(String(o.paid_amount), cur)}</dd></>}
            <dt>Оформил</dt><dd>{o.created_by_name ?? '—'}</dd>
            {o.confirmed_at && <><dt>Подтверждён</dt><dd>{fmtDateTime(o.confirmed_at)}{forManager && o.confirmed_by_name && ` · ${o.confirmed_by_name}`}</dd></>}
            {o.comment && <><dt>Комментарий</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{o.comment}</dd></>}
            {o.receipt_comment && <><dt>Претензия</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{o.receipt_comment}</dd></>}
          </dl>
        </section>
        <section className="card">
          <h2>Ход заказа</h2>
          <ul className="timeline">
            {history.map((h) => (
              <li key={h.id}>
                <strong>{ORDER_STATUS[h.status] ?? h.status}</strong>
                <span className="muted small"> · {fmtDateTime(h.created_at)} · {actorLabel(h.actor, h.full_name, forManager)}</span>
                {h.comment && (forManager || !h.comment.startsWith('Ошибка 1С')) && <div className="small">{h.comment}</div>}
              </li>
            ))}
          </ul>
        </section>
      </div>

      {children}

      <section className="card flush">
        <h2>Позиции</h2>
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr><th>№</th><th>Товар</th><th className="num">Кол-во</th><th className="num hide-sm">Базовая цена</th><th className="num hide-sm">Скидка</th><th className="num">Цена</th><th className="num">Сумма</th></tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.id}>
                  <td className="muted">{l.line_no}</td>
                  <td>{l.name}<div className="small muted">{l.sku ? `арт. ${l.sku}` : ''}{l.agreement_number && <> · соглашение <Link href={`${forManager ? '/manager' : ''}/agreements/${encodeURIComponent(l.agreement_number)}`}>{l.agreement_number}</Link></>}</div></td>
                  <td className="num">{fmtQty(String(l.qty))} {l.unit}{boxesLabel(String(l.qty), l as never) && <div className="small muted">{boxesLabel(String(l.qty), l as never)}</div>}</td>
                  <td className="num hide-sm">{fmtMoney(String(l.base_price))}</td>
                  <td className="num hide-sm">{Number(l.discount_pct) > 0 ? `${fmtQty(String(l.discount_pct))}%` : '—'}</td>
                  <td className="num">{fmtMoney(String(l.price))}</td>
                  <td className="num">{fmtMoney(String(l.amount))}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr><td colSpan={6}>Итого</td><td className="num">{fmtMoney(String(o.total), cur)}</td></tr></tfoot>
          </table>
        </div>
      </section>

      <section className="card flush">
        <h2>Документы</h2>
        {documents.length === 0 ? (
          <div className="empty">Документы появятся после выставления счёта в 1С.</div>
        ) : (
          <div className="table-wrap"><table className="data"><tbody>
            {documents.map((d) => (
              <tr key={d.id}>
                <td>{docLabel(d.kind)} № {d.number ?? '—'}</td>
                <td className="muted">{fmtDate(d.doc_date)}</td>
                <td className="hide-sm">{d.status && <span className="badge">{d.status}</span>}</td>
                <td className="num">{d.amount !== null ? fmtMoney(String(d.amount), d.currency) : ''}</td>
                <td className="num">{d.file_id ? <a href={`/files/${d.file_id}`} target="_blank">PDF</a> : <span className="muted small">без файла</span>}</td>
              </tr>
            ))}
          </tbody></table></div>
        )}
      </section>
    </div>
  );
}
