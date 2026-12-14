import Link from 'next/link';
import {
  deleteManualPaymentAction, manualBalanceAction, manualInvoiceAction, manualPaymentAction, manualShipmentAction,
} from '@/app/actions/manual';
import { ConfirmButton } from '@/components/ConfirmButton';
import { Empty, Flash, PaymentBadge } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtDate, fmtMoney, todayKz } from '@/lib/money';
import { exchangeConnected } from '@/lib/portal/manual';

// Ручной обмен с 1С: всё, что обычно приходит из 1С, менеджер вносит здесь, по шагам заказа.
export default async function ManualExchangePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const today = todayKz();
  const t = user.tenant_id;

  const [toInvoice, toShip, toPay, contracts, recentPayments, connected] = await Promise.all([
    sql`select o.number, o.order_date, o.confirmed_at, o.ready_date, o.currency, o.total, cp.name as counterparty, ct.number as contract,
               (select count(*)::int from order_lines l where l.order_id = o.id) as lines
        from orders o join counterparties cp on cp.id = o.counterparty_id join contracts ct on ct.id = o.contract_id
        where o.tenant_id = ${t} and o.status = 'confirmed' and o.invoice_guid_1c is null
        order by o.confirmed_at nulls last, o.number`,
    sql`select o.number, o.invoice_number, o.invoice_date, o.invoice_amount, o.currency, o.ready_date, o.payment_status,
               o.delivery_method, cp.name as counterparty
        from orders o join counterparties cp on cp.id = o.counterparty_id
        where o.tenant_id = ${t} and o.status = 'invoiced'
        order by o.ready_date nulls last, o.invoice_date, o.number`,
    sql`select o.number, o.status, o.invoice_number, o.invoice_date, o.invoice_amount, o.paid_amount, o.currency, o.payment_status,
               cp.name as counterparty
        from orders o join counterparties cp on cp.id = o.counterparty_id
        where o.tenant_id = ${t} and o.status in ('invoiced', 'shipped') and o.payment_status <> 'paid'
        order by o.invoice_date, o.number`,
    sql`select c.id, c.number, c.currency, cp.name as counterparty, b.as_of, b.debt, b.advance, b.overdue
        from contracts c join counterparties cp on cp.id = c.counterparty_id
        left join balances b on b.contract_id = c.id
        where c.tenant_id = ${t} and c.active and not cp.deleted
          and (exists (select 1 from profiles p where p.counterparty_id = cp.id and p.active)
               or exists (select 1 from orders o where o.contract_id = c.id))
        order by cp.name, c.number`,
    sql`select p.id, p.pay_date, p.amount, p.currency, p.purpose, p.guid_1c, cp.name as counterparty, o.number as order_number
        from payments p join counterparties cp on cp.id = p.counterparty_id
        left join orders o on o.tenant_id = p.tenant_id and o.invoice_guid_1c = p.invoice_guid_1c
        where p.tenant_id = ${t} and not p.deleted and p.guid_1c like 'manual:%'
        order by p.updated_at desc limit 15`,
    exchangeConnected(sql, t),
  ]);

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Ручной обмен с 1С</h1>
          <p className="muted" style={{ margin: 0 }}>
            Пока 1С не подключена, счета, накладные, оплаты и сальдо вносите здесь — клиент сразу видит их в кабинете.
            Порядок: заказ подтверждён → ввели в 1С и выставили счёт → отгрузили → оплата.
          </p>
        </div>
        <div className="row">
          <Link href="/manager/manual/setup" className="btn small">Подключение клиента</Link>
          <Link href="/manager/exchange" className="btn small">Журнал обмена</Link>
        </div>
      </div>
      <Flash ok={sp.ok} error={sp.err} />
      {connected && (
        <div className="alert warn">1С уже обращается к порталу. Не вносите вручную то, что придёт из 1С: документ задвоится.</div>
      )}

      <section className="card flush">
        <h2 className="row">
          1. Ввести в 1С и выставить счёт
          <span className="spacer" />
          {toInvoice.length > 0 && <a href="/manager/manual/orders.csv" className="btn small">Скачать все для 1С (Excel)</a>}
        </h2>
        {toInvoice.length === 0 ? <Empty>Подтверждённых заказов без счёта нет.</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Заказ</th><th className="num">Сумма</th><th className="hide-sm">Готовность</th><th>Счёт из 1С</th></tr></thead>
            <tbody>
              {toInvoice.map((o) => (
                <tr key={o.number}>
                  <td>
                    <Link href={`/manager/orders/${o.number}`}>{o.number}</Link>
                    <div className="small muted">{o.counterparty} · дог. {o.contract} · {o.lines} поз.</div>
                    <div className="small"><Link href={`/spec/${o.number}`}>Спецификация</Link> · <a href={`/manager/manual/orders.csv?number=${encodeURIComponent(o.number)}`}>Excel для 1С</a></div>
                  </td>
                  <td className="num nowrap">{fmtMoney(o.total, o.currency)}</td>
                  <td className="hide-sm small">{o.ready_date ? fmtDate(o.ready_date) : '—'}</td>
                  <td>
                    <details className="act">
                      <summary className="btn small primary">Внести счёт</summary>
                      <form action={manualInvoiceAction} className="form-grid">
                        <input type="hidden" name="number" value={o.number} />
                        <label className="field">№ счёта в 1С<input name="invoice_number" required maxLength={50} /></label>
                        <label className="field">Дата<input type="date" name="invoice_date" required defaultValue={today} max={today} /></label>
                        <label className="field">Сумма, {o.currency}<input name="amount" required inputMode="decimal" defaultValue={String(o.total)} /></label>
                        <label className="field">PDF счёта (по желанию)<input type="file" name="pdf" accept=".pdf,application/pdf" /></label>
                        <div><button className="btn primary">Сохранить</button></div>
                      </form>
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>

      <section className="card flush">
        <h2>2. Отгрузить</h2>
        {toShip.length === 0 ? <Empty>Счетов, которые ждут отгрузки, нет.</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Заказ</th><th>Счёт</th><th className="hide-sm">Готовность</th><th>Накладная из 1С</th></tr></thead>
            <tbody>
              {toShip.map((o) => (
                <tr key={o.number}>
                  <td>
                    <Link href={`/manager/orders/${o.number}`}>{o.number}</Link>
                    <div className="small muted">{o.counterparty} · {o.delivery_method === 'pickup' ? 'самовывоз' : 'доставка'}</div>
                  </td>
                  <td className="small">№ {o.invoice_number} от {fmtDate(o.invoice_date)}<div>{fmtMoney(o.invoice_amount, o.currency)} <PaymentBadge status={o.payment_status} /></div></td>
                  <td className="hide-sm small">{o.ready_date ? fmtDate(o.ready_date) : '—'}</td>
                  <td>
                    <details className="act">
                      <summary className="btn small primary">Внести отгрузку</summary>
                      <form action={manualShipmentAction} className="form-grid">
                        <input type="hidden" name="number" value={o.number} />
                        <label className="field">№ накладной (З-2)<input name="doc_number" required maxLength={50} /></label>
                        <label className="field">Дата<input type="date" name="doc_date" required defaultValue={today} max={today} /></label>
                        <label className="field">№ ТТН (по желанию)<input name="ttn_number" maxLength={50} /></label>
                        <label className="field">PDF накладной<input type="file" name="pdf" accept=".pdf,application/pdf" /></label>
                        <label className="field">PDF ТТН<input type="file" name="ttn_pdf" accept=".pdf,application/pdf" /></label>
                        <div><button className="btn primary">Сохранить</button></div>
                      </form>
                      <p className="small muted" style={{ margin: '6px 0 0' }}>Позиции накладной берутся из заказа, сумма — из счёта. Если отгрузили не всё — поправьте сальдо ниже.</p>
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>

      <section className="card flush">
        <h2>3. Оплаты</h2>
        {toPay.length === 0 ? <Empty>Неоплаченных счетов нет.</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Заказ</th><th className="num">Счёт</th><th className="num">Оплачено</th><th>Оплата из банка</th></tr></thead>
            <tbody>
              {toPay.map((o) => {
                const rest = Math.max(0, Number(o.invoice_amount) - Number(o.paid_amount));
                return (
                  <tr key={o.number}>
                    <td><Link href={`/manager/orders/${o.number}`}>{o.number}</Link><div className="small muted">{o.counterparty} · счёт № {o.invoice_number}</div></td>
                    <td className="num nowrap">{fmtMoney(o.invoice_amount, o.currency)}</td>
                    <td className="num nowrap">{fmtMoney(o.paid_amount, o.currency)} <PaymentBadge status={o.payment_status} /></td>
                    <td>
                      <details className="act">
                        <summary className="btn small">Внести оплату</summary>
                        <form action={manualPaymentAction} className="form-grid">
                          <input type="hidden" name="number" value={o.number} />
                          <label className="field">Дата<input type="date" name="pay_date" required defaultValue={today} max={today} /></label>
                          <label className="field">Сумма, {o.currency}<input name="amount" required inputMode="decimal" defaultValue={rest.toFixed(2)} /></label>
                          <label className="field">Назначение (по желанию)<input name="purpose" maxLength={500} /></label>
                          <div><button className="btn primary">Сохранить</button></div>
                        </form>
                      </details>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table></div>
        )}
        {contracts.length > 0 && (
          <details className="act" style={{ padding: '12px 18px' }}>
            <summary className="btn small">Оплата без заказа (аванс, погашение долга)</summary>
            <form action={manualPaymentAction} className="form-grid">
              <label className="field">Договор
                <select name="contract_id" required defaultValue="">
                  <option value="" disabled>Выберите</option>
                  {contracts.map((c) => <option key={c.id} value={c.id}>{c.counterparty} · № {c.number} · {c.currency}</option>)}
                </select>
              </label>
              <label className="field">Дата<input type="date" name="pay_date" required defaultValue={today} max={today} /></label>
              <label className="field">Сумма<input name="amount" required inputMode="decimal" /></label>
              <label className="field">Назначение<input name="purpose" maxLength={500} /></label>
              <div><button className="btn primary">Сохранить</button></div>
            </form>
          </details>
        )}
        {recentPayments.length > 0 && (
          <details className="how small">
            <summary>Последние оплаты, внесённые вручную ({recentPayments.length})</summary>
            <div className="table-wrap"><table className="data">
              <tbody>
                {recentPayments.map((p) => (
                  <tr key={p.id}>
                    <td className="nowrap">{fmtDate(p.pay_date)}</td>
                    <td>{p.counterparty}{p.order_number ? ` · ${p.order_number}` : ''}<div className="muted">{p.purpose}</div></td>
                    <td className="num nowrap">{fmtMoney(p.amount, p.currency)}</td>
                    <td>
                      <form action={deleteManualPaymentAction}>
                        <input type="hidden" name="payment_id" value={p.id} />
                        <ConfirmButton className="btn small" confirmLabel="Удалить" title="Удалить оплату?"
                          message={<>{p.counterparty}, {fmtMoney(p.amount, p.currency)} от {fmtDate(p.pay_date)}. Статус оплаты заказа пересчитается.</>}>
                          Удалить
                        </ConfirmButton>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          </details>
        )}
      </section>

      <section className="card flush">
        <h2>4. Сальдо по договорам</h2>
        <p className="small muted" style={{ padding: '0 18px', margin: 0 }}>
          Из 1С: оборотно-сальдовая ведомость по 1210/3510 или акт сверки. По сальдо портал считает кредитный лимит и просрочку
          при новом заказе, клиент видит его в «Финансах». Обновляйте хотя бы раз в неделю и после крупных оплат.
        </p>
        {contracts.length === 0 ? <Empty>Нет договоров клиентов с доступом к порталу. <Link href="/manager/manual/setup">Подключить клиента</Link></Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Договор</th><th className="num">Долг</th><th className="num">Аванс</th><th className="num">Просрочка</th><th className="hide-sm">На дату</th><th /></tr></thead>
            <tbody>
              {contracts.map((c) => {
                const old = !c.as_of || (Date.now() - new Date(c.as_of).getTime()) / 86_400_000 > 7;
                return (
                  <tr key={c.id}>
                    <td>{c.counterparty}<div className="small muted">№ {c.number} · {c.currency}</div></td>
                    <td className="num nowrap">{c.as_of ? fmtMoney(c.debt, c.currency) : '—'}</td>
                    <td className="num nowrap">{c.as_of ? fmtMoney(c.advance, c.currency) : '—'}</td>
                    <td className="num nowrap">{c.as_of ? (Number(c.overdue) > 0 ? <span className="badge bad">{fmtMoney(c.overdue, c.currency)}</span> : '0') : '—'}</td>
                    <td className="hide-sm small">{c.as_of ? <span className={old ? 'badge warn' : ''}>{fmtDate(c.as_of)}</span> : <span className="badge warn">нет</span>}</td>
                    <td>
                      <details className="act">
                        <summary className="btn small">Обновить</summary>
                        <form action={manualBalanceAction} className="form-grid">
                          <input type="hidden" name="contract_id" value={c.id} />
                          <label className="field">На дату<input type="date" name="as_of" required defaultValue={today} max={today} /></label>
                          <label className="field">Долг клиента<input name="debt" inputMode="decimal" placeholder="0" /></label>
                          <label className="field">Аванс клиента<input name="advance" inputMode="decimal" placeholder="0" /></label>
                          <label className="field">Из долга просрочено<input name="overdue" inputMode="decimal" placeholder="0" /></label>
                          <div><button className="btn primary">Сохранить</button></div>
                        </form>
                      </details>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table></div>
        )}
      </section>
    </div>
  );
}
