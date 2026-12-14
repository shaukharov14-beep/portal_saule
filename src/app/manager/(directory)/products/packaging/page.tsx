import Link from 'next/link';
import { managerOrderSettings, managerPackaging } from '@/app/actions/manager';
import { Empty, Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtQty } from '@/lib/money';
import { getOrderSettings } from '@/lib/portal/orderflow';

/**
 * Упаковка товаров для заказа в коробках и паллетах и итогов в кг и м³.
 * Вложение в коробку и вес приходят из 1С; коробок на паллете и объём коробки заполняются здесь.
 */
export default async function ProductsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const q = (sp.q ?? '').trim();
  const onlyEmpty = sp.empty === '1';
  const products = await sql`
    select id, sku, name, group_name, unit, pack_qty, weight_gross, weight_net, boxes_per_pallet, box_volume_m3, is_new
    from products
    where tenant_id = ${user.tenant_id} and active
      ${q ? sql`and (name ilike ${'%' + q + '%'} or sku ilike ${'%' + q + '%'})` : sql``}
      ${onlyEmpty ? sql`and (boxes_per_pallet is null or box_volume_m3 is null)` : sql``}
    order by group_name nulls last, name
    limit 300`;
  const [stat] = await sql`
    select count(*)::int as n,
           count(*) filter (where boxes_per_pallet is not null and box_volume_m3 is not null)::int as full
    from products where tenant_id = ${user.tenant_id} and active`;
  const settings = await getOrderSettings(sql, user.tenant_id);
  const back = '/manager/products/packaging' + (q || onlyEmpty ? `?${new URLSearchParams({ ...(q ? { q } : {}), ...(onlyEmpty ? { empty: '1' } : {}) })}` : '');

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Упаковка и новинки</h1>
          <p className="muted" style={{ margin: 0 }}>
            Клиент заказывает в штуках, коробках или паллетах и видит итог в деньгах, килограммах и кубах.
            Вложение и вес — из 1С, коробок на паллете и объём коробки — здесь. Заполнено {stat.full} из {stat.n}. «Новинка» — отметка в каталоге клиента; менеджер предлагает новинки при подтверждении заказа.
          </p>
        </div>
      </div>
      <Flash ok={sp.ok} error={sp.err} />

      <form action={managerOrderSettings} className="card row" style={{ gap: 12, alignItems: 'end' }}>
        <label className="field">Целевой запас у клиента, дней
          <input name="stock_cover_days" type="number" min={7} max={120} defaultValue={settings.stock_cover_days} style={{ width: 120 }} />
        </label>
        <button className="btn">Сохранить</button>
        <span className="small muted" style={{ flex: 1, minWidth: 260 }}>
          Для заказа «по остаткам»: предложение = средние продажи клиента в день (его закупки за 90 дней) × запас − остаток, вверх до целой коробки.
        </span>
      </form>

      <form className="row" method="get">
        <input name="q" defaultValue={q} placeholder="Название или артикул" style={{ minWidth: 260 }} />
        <label className="row small" style={{ gap: 6 }}><input type="checkbox" name="empty" value="1" defaultChecked={onlyEmpty} /> только незаполненные</label>
        <button className="btn">Найти</button>
        {(q || onlyEmpty) && <Link href="/manager/products/packaging" className="small">сбросить</Link>}
      </form>

      <form action={managerPackaging} className="card flush">
        <input type="hidden" name="back" value={back} />
        {products.length === 0 ? <Empty>Товаров нет — они приходят из 1С.</Empty> : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Товар</th>
                  <th className="num">Вложение (1С)</th>
                  <th className="num hide-sm">Вес брутто (1С)</th>
                  <th className="num">Коробок на паллете</th>
                  <th className="num">Объём коробки, м³</th>
                  <th className="num">Новинка</th>
                </tr>
              </thead>
              <tbody>
                {products.map((p) => (
                  <tr key={p.id}>
                    <td>{p.name}<div className="small muted">{[p.sku && `арт. ${p.sku}`, p.group_name].filter(Boolean).join(' · ')}</div></td>
                    <td className="num">{p.pack_qty ? `${fmtQty(String(p.pack_qty))} ${p.unit}` : <span className="badge warn">нет</span>}</td>
                    <td className="num hide-sm">{p.weight_gross ?? p.weight_net ? `${fmtQty(String(p.weight_gross ?? p.weight_net))} кг` : <span className="badge warn">нет</span>}</td>
                    <td className="num"><input className="qty" name={`pal_${p.id}`} inputMode="numeric" defaultValue={p.boxes_per_pallet ?? ''} aria-label={`Коробок на паллете: ${p.name}`} /></td>
                    <td className="num"><input className="qty" name={`vol_${p.id}`} inputMode="decimal" defaultValue={p.box_volume_m3 === null ? '' : fmtQty(String(p.box_volume_m3)).replace(/\s/g, '').replace(',', '.')} aria-label={`Объём коробки: ${p.name}`} /></td>
                    <td className="num"><input type="checkbox" name={`new_${p.id}`} defaultChecked={p.is_new} aria-label={`Новинка: ${p.name}`} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {products.length > 0 && (
          <div className="row" style={{ padding: 16, borderTop: '1px solid var(--line)' }}>
            <button className="btn primary">Сохранить</button>
            {products.length === 300 && <span className="small muted">Показаны первые 300 — уточните поиск.</span>}
          </div>
        )}
      </form>
    </div>
  );
}
