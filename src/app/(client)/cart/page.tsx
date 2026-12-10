import Link from 'next/link';
import { clearCart, placeOrder, setCartQty } from '@/app/actions/client';
import { ConfirmButton } from '@/components/ConfirmButton';
import { Empty, Flash } from '@/components/ui';
import { fmtMoney, fmtQty, toCents } from '@/lib/money';
import { clientContext } from '@/lib/portal/context';
import { cartWithPrices } from '@/lib/portal/orders';

export default async function CartPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const { user, sql, contract } = await clientContext();
  if (!contract) return null;
  const { lines, total } = await cartWithPrices(sql, user, contract.id);
  const [bal] = await sql`select debt, overdue from balances where tenant_id = ${user.tenant_id} and contract_id = ${contract.id}`;
  const cur = contract.currency;
  const blocked = lines.some((l) => l.unavailable);

  const warnings: string[] = [];
  if (bal && toCents(String(bal.overdue)) > 0n) warnings.push(`просроченная задолженность ${fmtMoney(String(bal.overdue), cur)}`);
  if (contract.credit_limit && bal && toCents(String(bal.debt)) + toCents(total) > toCents(contract.credit_limit)) {
    warnings.push(`сумма долга и заказа больше кредитного лимита ${fmtMoney(contract.credit_limit, cur)}`);
  }

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Корзина</h1>
          <p className="muted" style={{ margin: 0 }}>Договор {contract.number} · {cur}. Цены пересчитываются на дату отправки заказа.</p>
        </div>
        <Link href="/catalog" className="btn">← В каталог</Link>
      </div>
      <Flash ok={sp.ok} error={sp.err} />

      {lines.length === 0 ? (
        <div className="card"><Empty>Корзина пуста. <Link href="/catalog">Выберите товары в каталоге</Link>.</Empty></div>
      ) : (
        <>
          <div className="card flush">
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr><th>Товар</th><th className="num">Цена</th><th className="num">Количество</th><th className="num">Сумма</th><th /></tr>
                </thead>
                <tbody>
                  {lines.map((l) => (
                    <tr key={l.product_id}>
                      <td>
                        {l.name}
                        {l.unavailable
                          ? <div className="small" style={{ color: 'var(--bad)' }}>Нет в каталоге по вашему договору — удалите позицию</div>
                          : <div className="small muted">{l.sku ? `арт. ${l.sku}` : ''}{l.agreement_number && <> · скидка {fmtQty(l.discount_pct)}% по соглашению <Link href={`/agreements/${encodeURIComponent(l.agreement_number)}`}>{l.agreement_number}</Link></>}</div>}
                      </td>
                      <td className="num">{l.unavailable ? '—' : fmtMoney(l.price)}</td>
                      <td className="num">
                        <form action={setCartQty} className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                          <input type="hidden" name="contract_id" value={contract.id} />
                          <input type="hidden" name="product_id" value={l.product_id} />
                          <input type="hidden" name="back" value="/cart" />
                          <input className="qty" name="qty" inputMode="decimal" defaultValue={fmtQty(l.qty).replace(/\s/g, '')} aria-label="Количество" />
                          <button className="btn small">OK</button>
                        </form>
                      </td>
                      <td className="num">{l.unavailable ? '—' : fmtMoney(l.amount)}</td>
                      <td className="num">
                        <form action={setCartQty}>
                          <input type="hidden" name="contract_id" value={contract.id} />
                          <input type="hidden" name="product_id" value={l.product_id} />
                          <input type="hidden" name="back" value="/cart" />
                          <input type="hidden" name="qty" value="0" />
                          <button className="btn link danger small" aria-label={`Удалить ${l.name}`}>Удалить</button>
                        </form>
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr><td colSpan={3}>Итого</td><td className="num">{fmtMoney(total, cur)}</td><td /></tr>
                </tfoot>
              </table>
            </div>
          </div>

          <form action={placeOrder} className="card stack" style={{ gap: 14 }}>
            <input type="hidden" name="contract_id" value={contract.id} />
            {warnings.length > 0 && (
              <div className="alert warn">Заказ уйдёт менеджеру на согласование: {warnings.join('; ')}.</div>
            )}
            <label className="field">
              Комментарий к заказу
              <textarea name="comment" maxLength={1000} placeholder="Например: желаемая дата отгрузки, адрес склада" />
            </label>
            <div className="row">
              <ConfirmButton className="btn primary" disabled={blocked}
                title="Отправить заказ?"
                message={<>Сумма заказа {fmtMoney(total, cur)}, позиций: {lines.length}. {warnings.length > 0
                  ? 'Заказ уйдёт менеджеру на согласование.'
                  : 'Заказ уйдёт менеджеру на подтверждение.'}</>}
                confirmLabel="Да, отправить" cancelLabel="Вернуться к корзине">
                Отправить заказ на {fmtMoney(total, cur)}
              </ConfirmButton>
              <span className="spacer" />
              <ConfirmButton className="btn link danger" tone="danger" formAction={clearCart}
                title="Очистить корзину?" message="Все позиции будут удалены из корзины."
                confirmLabel="Да, очистить" cancelLabel="Не очищать">
                Очистить корзину
              </ConfirmButton>
            </div>
          </form>
        </>
      )}
    </div>
  );
}
