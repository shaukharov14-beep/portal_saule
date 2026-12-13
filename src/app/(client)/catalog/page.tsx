import Link from 'next/link';
import { setCartQtys } from '@/app/actions/client';
import { CatalogCartForm, QtyCell } from '@/components/CatalogCartForm';
import { Empty, Flash } from '@/components/ui';
import { fmtDate, fmtMoney, fmtQty, todayKz } from '@/lib/money';
import { catalogFor } from '@/lib/portal/catalog';
import { clientContext } from '@/lib/portal/context';
import { unitOptions, unitsPer } from '@/lib/portal/packaging';

export default async function CatalogPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const { user, sql, contract } = await clientContext();
  if (!contract) return null;

  const today = todayKz();
  const all = await catalogFor(sql, user.tenant_id, contract, today);
  const cart = await sql`select product_id, qty from cart_items where user_id = ${user.user_id} and contract_id = ${contract.id}`;
  const inCart = new Map(cart.map((c) => [c.product_id as string, String(c.qty)]));

  const groups = [...new Set(all.map((i) => i.group_name ?? 'Без группы'))];
  const q = (sp.q ?? '').trim().toLowerCase();
  const group = sp.group ?? '';
  const items = all.filter((i) =>
    (!group || (i.group_name ?? 'Без группы') === group) &&
    (!q || i.name.toLowerCase().includes(q) || (i.sku ?? '').toLowerCase().includes(q)));

  const qs = new URLSearchParams();
  if (sp.q) qs.set('q', sp.q);
  if (group) qs.set('group', group);
  const back = '/catalog' + (qs.size ? `?${qs}` : '');
  const anyDiscount = items.some((i) => i.discount_pct !== '0');

  let lastGroup: string | null = null;
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Каталог</h1>
          <p className="muted" style={{ margin: 0 }}>
            Цены {contract.price_type_name ? `«${contract.price_type_name}»` : ''} на {fmtDate(today)} в {contract.currency}
            {anyDiscount && ' · со скидками по соглашениям'}
          </p>
        </div>
        <div className="row">
          <Link href="/catalog/pick" className="btn">Подобрать заказ</Link>
          {inCart.size > 0 && <Link href="/cart" className="btn primary">Корзина · {inCart.size}</Link>}
        </div>
      </div>
      <Flash ok={sp.ok} error={sp.err} />
      {all.length > 0 && <p className="muted small" style={{ margin: 0 }}>Укажите количество по нужным позициям — в штуках, коробках или паллетах — и нажмите «В корзину»: все отмеченные позиции попадут в корзину разом. Пустое поле или 0 — убрать позицию из корзины. Не знаете, с чего начать? <Link href="/catalog/pick">Подберите заказ</Link> по сумме, тоннажу или вашим остаткам.</p>}

      <form className="row" method="get">
        <input name="q" defaultValue={sp.q} placeholder="Название или артикул" style={{ minWidth: 260 }} />
        <select name="group" defaultValue={group}>
          <option value="">Все группы</option>
          {groups.map((g) => <option key={g} value={g}>{g}</option>)}
        </select>
        <button className="btn">Найти</button>
        {(q || group) && <Link href="/catalog" className="small">сбросить</Link>}
      </form>

      <div className="card flush">
        {all.length === 0 ? (
          <Empty>Для вашего договора пока не загружены цены. Они придут из 1С — обратитесь к менеджеру.</Empty>
        ) : items.length === 0 ? <Empty>Ничего не найдено.</Empty> : (
          <CatalogCartForm action={setCartQtys}>
            <input type="hidden" name="contract_id" value={contract.id} />
            <input type="hidden" name="back" value={back} />
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>Товар</th>
                    <th className="hide-sm">Вложение</th>
                    <th className="num">Цена</th>
                    <th className="num">Количество</th>
                  </tr>
                </thead>
                <tbody>
                  {items.flatMap((i) => {
                    const g = i.group_name ?? 'Без группы';
                    const rows = [];
                    if (!group && g !== lastGroup) {
                      lastGroup = g;
                      rows.push(<tr key={`g-${g}`} className="group"><td colSpan={4}>{g}</td></tr>);
                    }
                    const has = inCart.get(i.product_id);
                    rows.push(
                      <tr key={i.product_id}>
                        <td>
                          {i.name}{i.is_new && <> <span className="badge accent">Новинка</span></>}
                          <div className="small muted">{i.sku ? `арт. ${i.sku}` : ''}</div>
                        </td>
                        <td className="hide-sm muted small">
                          {i.pack_qty ? `${fmtQty(i.pack_qty)} ${i.unit}/кор.` : '—'}
                          {unitsPer(i, 'pallet') && <div>{i.boxes_per_pallet} кор./пал.</div>}
                        </td>
                        <td className="num">
                          {i.discount_pct !== '0' && (
                            <div className="small muted"><s>{fmtMoney(i.base_price)}</s> <Link href={`/agreements/${encodeURIComponent(i.agreement_number ?? '')}`} className="badge accent" title={`Соглашение ${i.agreement_number}`}>−{fmtQty(i.discount_pct)}%</Link></div>
                          )}
                          <strong>{fmtMoney(i.price, contract.currency)}</strong>
                          <span className="muted small"> / {i.unit}</span>
                        </td>
                        <td className="num">
                          <QtyCell productId={i.product_id} name={i.name} inCart={!!has} units={unitOptions(i)}
                            initial={has ? fmtQty(has).replace(/\s/g, '') : ''} />
                        </td>
                      </tr>,
                    );
                    return rows;
                  })}
                </tbody>
              </table>
            </div>
          </CatalogCartForm>
        )}
      </div>
    </div>
  );
}
