import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  managerApprovePO, managerConfirm, managerReadyDate, managerReject, managerRemoveOrderFile, managerResolveClaim, managerRetry,
  managerUploadOrderFile,
} from '@/app/actions/manager';
import { OrderFilesCard, ReadinessCard } from '@/components/OrderFlow';
import { OrderView } from '@/components/OrderView';
import { Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtDateTime, fmtMoney, plusDays, todayKz } from '@/lib/money';
import { loadOrder } from '@/lib/portal/queries';

export default async function ManagerOrderPage({ params, searchParams }: {
  params: Promise<{ number: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [{ number }, sp] = await Promise.all([params, searchParams]);
  const user = await requireManager();
  const sql = db();
  const data = await loadOrder(sql, user.tenant_id, decodeURIComponent(number));
  if (!data) notFound();
  const o = data.order;
  const [bal] = await sql`select * from balances where contract_id = ${o.contract_id}`;
  const [contract] = await sql`select credit_limit, payment_delay_days from contracts where id = ${o.contract_id}`;
  const canDecide = ['submitted', 'needs_approval'].includes(o.status);
  const canReject = canDecide || (o.status === 'confirmed' && !o.invoice_guid_1c);
  const cur = o.currency;
  const needsPO = data.ready.applies && data.ready.prepay && o.payment_status !== 'paid'
    && data.files.some((f) => f.category === 'payment_order');
  const poIds = [o.po_manager_by, o.po_accountant_by].filter(Boolean) as string[];
  const names = poIds.length ? await sql`select user_id, full_name from profiles where user_id = any(${poIds}::uuid[])` : [];
  const nameOf = (id: string | null) => names.find((n) => n.user_id === id)?.full_name ?? '';

  return (
    <div className="stack">
      <div><Link href="/manager/orders" className="small">← Все заказы</Link></div>
      <Flash ok={sp.ok} error={sp.err} />
      <OrderView data={data} forManager actions={o.exchange_error_code && o.status === 'confirmed' && (
        <form action={managerRetry}>
          <input type="hidden" name="number" value={o.number} />
          <button className="btn primary">Повторить отправку в 1С</button>
        </form>
      )}>
        {o.receipt_status === 'claim' && (
          <section className="card stack" style={{ gap: 10 }}>
            <h2 style={{ margin: 0 }}>Претензия клиента</h2>
            <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{o.receipt_comment}</p>
            <form action={managerResolveClaim} className="stack" style={{ gap: 8 }}>
              <input type="hidden" name="number" value={o.number} />
              <label className="field">Решение (увидит клиент)<textarea name="comment" required maxLength={1000} placeholder="Например: недостача допоставлена, оформлен возврат" /></label>
              <div><button className="btn primary">Закрыть претензию</button></div>
            </form>
          </section>
        )}
        <div className="grid-2">
          {data.ready.applies && (
            <ReadinessCard ready={data.ready} forManager approve={(needsPO || o.po_manager_at || o.po_accountant_at) && (
              <div className="stack" style={{ gap: 8, borderTop: '1px solid var(--line)', paddingTop: 10 }}>
                <strong className="small">Отгрузка по платёжному поручению</strong>
                {(['manager', 'accountant'] as const).map((as) => {
                  const at = as === 'manager' ? o.po_manager_at : o.po_accountant_at;
                  const by = as === 'manager' ? o.po_manager_by : o.po_accountant_by;
                  const label = as === 'manager' ? 'Менеджер' : 'Бухгалтер';
                  return at ? (
                    <div key={as} className="small">{label}: согласовано · {nameOf(by)} · {fmtDateTime(at)}</div>
                  ) : needsPO ? (
                    <form key={as} action={managerApprovePO} className="row">
                      <input type="hidden" name="number" value={o.number} />
                      <input type="hidden" name="as" value={as} />
                      <span className="small">{label}: ждёт</span>
                      <button className="btn small">Согласовать как {as === 'manager' ? 'менеджер' : 'бухгалтер'}</button>
                    </form>
                  ) : null;
                })}
                <span className="small muted">Нужны два разных сотрудника. Платёжное поручение — в «Файлах к заказу».</span>
              </div>
            )} />
          )}
          <OrderFilesCard files={data.files} number={o.number} selfId={user.user_id} isManager
            upload={managerUploadOrderFile} remove={managerRemoveOrderFile} />
        </div>
      </OrderView>

      <div className="grid-2">
        <section className="card">
          <h2>Взаиморасчёты по договору</h2>
          {bal ? (
            <dl className="dl">
              <dt>Задолженность</dt><dd>{fmtMoney(String(bal.debt), cur)}</dd>
              <dt>Просрочено</dt><dd style={Number(bal.overdue) > 0 ? { color: 'var(--bad)', fontWeight: 600 } : undefined}>{fmtMoney(String(bal.overdue), cur)}</dd>
              <dt>Аванс</dt><dd>{fmtMoney(String(bal.advance), cur)}</dd>
              <dt>Кредитный лимит</dt><dd>{contract.credit_limit ? fmtMoney(String(contract.credit_limit), cur) : 'не задан'}</dd>
              <dt>Отсрочка</dt><dd>{contract.payment_delay_days} дн.</dd>
              <dt>Данные 1С на</dt><dd>{fmtDateTime(bal.as_of)}</dd>
            </dl>
          ) : <p className="muted">Сальдо по договору из 1С ещё не приходило.</p>}
          <p className="small" style={{ marginTop: 12 }}><Link href={`/manager/clients/${o.cp_id}`}>Карточка контрагента →</Link></p>
        </section>

        {['confirmed', 'invoiced'].includes(o.status) && !canDecide && (
          <section className="card stack" style={{ gap: 10 }}>
            <h2 style={{ margin: 0 }}>Дата готовности</h2>
            <form action={managerReadyDate} className="row">
              <input type="hidden" name="number" value={o.number} />
              <input type="date" name="ready_date" required min={todayKz()} defaultValue={o.ready_date ? String(o.ready_date instanceof Date ? o.ready_date.toISOString() : o.ready_date).slice(0, 10) : ''} />
              <button className="btn">Изменить</button>
            </form>
            <p className="small muted" style={{ margin: 0 }}>Клиент видит дату в заказе и готовит оплату, доверенность и транспорт к этому дню.</p>
          </section>
        )}
        {(canDecide || canReject) && (
          <section className="card stack" style={{ gap: 14 }}>
            <h2 style={{ margin: 0 }}>Решение</h2>
            {canDecide && (
              <form action={managerConfirm} className="stack" style={{ gap: 10 }}>
                <input type="hidden" name="number" value={o.number} />
                <label className="field">Дата готовности заказа (увидит клиент)
                  <input type="date" name="ready_date" required min={todayKz()} defaultValue={plusDays(todayKz(), 2)} style={{ maxWidth: 200 }} />
                </label>
                <label className="field">Комментарий для клиента (необязательно)<textarea name="comment" maxLength={1000} placeholder="Например: предлагаем добавить новинку — вафли «…», и напоминаем про позицию «…»" /></label>
                <div><button className="btn primary">{o.status === 'needs_approval' ? 'Согласовать и подтвердить' : 'Подтвердить'}</button></div>
                <p className="small muted" style={{ margin: 0 }}>После подтверждения 1С создаст «Счёт на оплату» при следующем обмене.</p>
              </form>
            )}
            {canReject && (
              <form action={managerReject} className="stack" style={{ gap: 10, borderTop: canDecide ? '1px solid var(--line)' : 0, paddingTop: canDecide ? 14 : 0 }}>
                <input type="hidden" name="number" value={o.number} />
                <label className="field">Причина отклонения (увидит контрагент)<textarea name="comment" required maxLength={1000} /></label>
                <div><button className="btn danger">Отклонить заказ</button></div>
              </form>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
