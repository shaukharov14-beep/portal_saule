import { notFound } from 'next/navigation';
import { cancelOrder, clientReceipt, clientRemoveOrderFile, clientUploadOrderFile } from '@/app/actions/client';
import { ConfirmButton } from '@/components/ConfirmButton';
import { OrderFilesCard, ReadinessCard } from '@/components/OrderFlow';
import { OrderView } from '@/components/OrderView';
import { Flash } from '@/components/ui';
import { clientContext } from '@/lib/portal/context';
import { loadOrder } from '@/lib/portal/queries';
import { clientDocKinds, DOC_KINDS, loadShipDocs } from '@/lib/portal/shipdocs';

export default async function ClientOrderPage({ params, searchParams }: {
  params: Promise<{ number: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [{ number }, sp] = await Promise.all([params, searchParams]);
  const { user, sql } = await clientContext();
  const data = await loadOrder(sql, user.tenant_id, decodeURIComponent(number), user.counterparty_id);
  if (!data) notFound();
  const o = data.order;
  const canCancel = ['submitted', 'needs_approval'].includes(o.status);
  const canReceive = ['shipped', 'closed'].includes(o.status) && !['received', 'resolved'].includes(o.receipt_status ?? '');
  const closedOut = ['rejected', 'cancelled'].includes(o.status);
  const ship = await loadShipDocs(sql, user.tenant_id, o.number);
  const docKinds = ship ? clientDocKinds(ship) : [];
  const docHref = `/shipdocs/${encodeURIComponent(o.number)}`;

  return (
    <div className="stack">
      <Flash ok={sp.ok} error={sp.err} />
      <OrderView data={data} actions={canCancel && (
        <form action={cancelOrder}>
          <input type="hidden" name="number" value={o.number} />
          <ConfirmButton className="btn danger" tone="danger"
            title={`Отменить заказ ${o.number}?`}
            message="Заказ будет отменён. Чтобы восстановить его, придётся оформить заказ заново."
            confirmLabel="Да, отменить заказ" cancelLabel="Не отменять">
            Отменить заказ
          </ConfirmButton>
        </form>
      )}>
        {docKinds.length > 0 && (
          <section className="card stack" style={{ gap: 12 }}>
            <h2 style={{ margin: 0 }}>Сопроводительные документы</h2>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <a className="btn primary" href={`${docHref}?d=${docKinds.join(',')}`} target="_blank" rel="noopener">Весь комплект</a>
              {DOC_KINDS.filter((k) => docKinds.includes(k.key)).map((k) => (
                <a key={k.key} className="btn" href={`${docHref}?d=${k.key}`} target="_blank" rel="noopener">{k.label}</a>
              ))}
            </div>
            <p className="small muted" style={{ margin: 0 }}>
              Документы открываются в новой вкладке, «Печать / PDF» сохраняет их файлом.
              {!docKinds.includes('cmr') && ' CMR и ТТН появятся, когда менеджер внесёт данные машины.'}
              {' '}Счета и накладные из 1С — в блоке «Документы» ниже.
            </p>
          </section>
        )}
        {canReceive && (
          <section className="card stack" style={{ gap: 12 }}>
            <h2 style={{ margin: 0 }}>Приёмка товара</h2>
            {o.receipt_status === 'claim' ? (
              <p className="muted" style={{ margin: 0 }}>Претензия отправлена менеджеру. Решение появится в ходе заказа.</p>
            ) : (
              <>
                <p className="muted small" style={{ margin: 0 }}>Заказ считается завершённым, когда вы получили товар на складе и не имеете претензий. Если есть дефекты или расхождение по количеству — приложите акт претензии в «Файлы к заказу» и опишите проблему.</p>
                <div className="grid-2">
                  <form action={clientReceipt}>
                    <input type="hidden" name="number" value={o.number} />
                    <input type="hidden" name="kind" value="received" />
                    <ConfirmButton className="btn primary" title="Подтвердить получение?"
                      message="Товар получен в полном объёме, претензий нет. Заказ будет завершён." confirmLabel="Да, получен без претензий">
                      Получено, претензий нет
                    </ConfirmButton>
                  </form>
                  <form action={clientReceipt} className="stack" style={{ gap: 8 }}>
                    <input type="hidden" name="number" value={o.number} />
                    <input type="hidden" name="kind" value="claim" />
                    <label className="field">Претензия<textarea name="comment" required maxLength={1000} placeholder="Что не так: позиции, количество, дефекты" /></label>
                    <div><button className="btn danger">Отправить претензию</button></div>
                  </form>
                </div>
              </>
            )}
          </section>
        )}
        <div className="grid-2">
          {data.ready.applies && <ReadinessCard ready={data.ready} />}
          {!closedOut && (
            <OrderFilesCard files={data.files} number={o.number} selfId={user.user_id} isManager={false}
              upload={clientUploadOrderFile} remove={clientRemoveOrderFile} />
          )}
        </div>
      </OrderView>
    </div>
  );
}
