import Link from 'next/link';
import { setCartQtys, stockPick } from '@/app/actions/client';
import { Empty, Flash } from '@/components/ui';
import { fmtMoney, fmtQty, lineAmount, toCents, centsToString, todayKz } from '@/lib/money';
import { catalogFor, type CatalogItem } from '@/lib/portal/catalog';
import { clientContext } from '@/lib/portal/context';
import { boxesLabel, fmtKg, fmtM3, totalsOf } from '@/lib/portal/packaging';
import { pickByBudget, qtyStr, soldQty } from '@/lib/portal/pick';
import { getOrderSettings } from '@/lib/portal/orderflow';

type SP = Record<string, string | undefined>;

/** Итог подбора: сумма, вес, объём. */
function Summary({ lines, currency }: { lines: { item: CatalogItem; qty: number }[]; currency: string }) {
  const withQty = lines.filter((l) => l.qty > 0);
  const total = withQty.reduce((s, l) => s + lineAmount(toCents(l.item.price), qtyStr(l.qty)), 0n);
  const t = totalsOf(withQty.map((l) => ({ qty: l.qty, pack: l.item })));
  return (
    <div className="row small" style={{ gap: 18 }}>
      <span>Позиций: <strong>{withQty.length}</strong></span>
      <span>Сумма: <strong>{fmtMoney(centsToString(total), currency)}</strong></span>
      <span>Вес: <strong>{fmtKg(t.kg)}</strong>{t.noWeight > 0 && <span className="muted"> (без веса: {t.noWeight})</span>}</span>
      {t.m3 > 0 && <span>Объём: <strong>{fmtM3(t.m3)}</strong></span>}
      {t.boxes > 0 && <span>Коробок: <strong>{fmtQty(Math.round(t.boxes * 10) / 10)}</strong></span>}
      {t.pallets > 0 && t.noPallet === 0 && <span>Паллет: <strong>{fmtQty(Math.round(t.pallets * 100) / 100)}</strong></span>}
    </div>
  );
}

/** Таблица предложения: количество можно поправить, в корзину уходит всё разом. */
function ProposalForm({ contractId, basis, rows, currency, extraHead, extraCells }: {
  contractId: string; basis: 'budget' | 'stock'; currency: string;
  rows: { item: CatalogItem; qty: number }[];
  extraHead?: React.ReactNode; extraCells?: (i: number) => React.ReactNode;
}) {
  return (
    <form action={setCartQtys} className="card flush">
      <input type="hidden" name="contract_id" value={contractId} />
      <input type="hidden" name="back" value="/cart" />
      <input type="hidden" name="basis" value={basis} />
      <div style={{ padding: '14px 20px' }}><Summary lines={rows} currency={currency} /></div>
      <div className="table-wrap">
        <table className="data">
          <thead><tr><th>Товар</th>{extraHead}<th className="num">Цена</th><th className="num">Заказ, ед.</th></tr></thead>
          <tbody>
            {rows.map((r, idx) => (
              <tr key={r.item.product_id}>
                <td>{r.item.name}<div className="small muted">{r.item.sku ? `арт. ${r.item.sku}` : ''}{r.item.pack_qty ? ` · ${fmtQty(r.item.pack_qty)} ${r.item.unit}/кор.` : ''}</div></td>
                {extraCells?.(idx)}
                <td className="num">{fmtMoney(r.item.price)}</td>
                <td className="num">
                  <input className="qty" name={`qty_${r.item.product_id}`} inputMode="decimal"
                    defaultValue={r.qty > 0 ? qtyStr(r.qty).replace('.', ',') : ''} placeholder="0" aria-label={`Количество: ${r.item.name}`} />
                  <span className="muted small"> {r.item.unit}</span>
                  {r.qty > 0 && boxesLabel(r.qty, r.item) && <div className="small muted">{boxesLabel(r.qty, r.item)}</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="row" style={{ padding: 16, borderTop: '1px solid var(--line)' }}>
        <button className="btn primary">Положить в корзину</button>
        <span className="small muted">Количество можно увеличить или уменьшить. По этим позициям количество в корзине заменится на указанное, остальная корзина не меняется.</span>
      </div>
    </form>
  );
}

export default async function PickPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const { user, sql, contract } = await clientContext();
  if (!contract) return null;
  const mode = sp.mode === 'stock' ? 'stock' : 'budget';
  const catalog = await catalogFor(sql, user.tenant_id, contract, todayKz());
  const cur = contract.currency;

  let body: React.ReactNode;
  if (catalog.length === 0) {
    body = <div className="card"><Empty>Для вашего договора пока не загружены цены — подбор недоступен.</Empty></div>;
  } else if (mode === 'budget') {
    const kind = sp.kind === 'kg' ? 'kg' : 'amount';
    const value = Number(String(sp.value ?? '').replace(/\s/g, '').replace(',', '.'));
    const positions = Math.min(60, Math.max(1, Number(sp.n) || 12));
    const has = Number.isFinite(value) && value > 0;
    const res = has ? await pickByBudget(sql, user.tenant_id, catalog, { kind, value: kind === 'kg' ? value * 1000 : value, positions }) : null;
    body = (
      <>
        <form method="get" className="card stack" style={{ gap: 12 }}>
          <input type="hidden" name="mode" value="budget" />
          <p className="muted small" style={{ margin: 0 }}>
            Для новых клиентов и пробных заказов: укажите бюджет в деньгах или в тоннах — портал предложит ассортимент
            из самых продаваемых позиций фабрики в пропорции их продаж, целыми коробками.
          </p>
          <div className="form-grid">
            <label className="field">Подобрать на
              <select name="kind" defaultValue={kind}>
                <option value="amount">сумму, {cur}</option>
                <option value="kg">тоннаж, т</option>
              </select>
            </label>
            <label className="field">Значение<input name="value" inputMode="decimal" required defaultValue={sp.value ?? ''} placeholder={kind === 'kg' ? 'например 2,5' : 'например 3 000 000'} /></label>
            <label className="field">Позиций в заказе<input name="n" type="number" min={1} max={60} defaultValue={positions} /></label>
            <div><button className="btn primary">Подобрать</button></div>
          </div>
        </form>
        {res && (res.lines.length === 0
          ? <div className="card"><Empty>Не удалось подобрать: {kind === 'kg' ? 'у товаров не заполнен вес' : 'нет цен'}. Обратитесь к менеджеру.</Empty></div>
          : <>
              {!res.basedOnSales && <div className="alert info">Истории продаж пока нет — позиции распределены поровну. Менеджер при подтверждении подскажет ассортимент.</div>}
              <ProposalForm contractId={contract.id} basis="budget" currency={cur} rows={res.lines} />
            </>)}
      </>
    );
  } else {
    const settings = await getOrderSettings(sql, user.tenant_id);
    const reportId = sp.report && /^[0-9a-f-]{36}$/i.test(sp.report) ? sp.report : null;
    const [report] = reportId ? await sql`
      select id, report_date, cover_days from stock_reports
      where id = ${reportId} and counterparty_id = ${user.counterparty_id} and contract_id = ${contract.id}` : [];
    if (report) {
      const lines = await sql`select product_id, stock_qty, daily_qty, suggested from stock_report_lines where report_id = ${report.id}`;
      const byId = new Map(catalog.map((i) => [i.product_id, i]));
      const rows = lines.filter((l) => byId.has(l.product_id)).map((l) => ({
        item: byId.get(l.product_id)!, qty: Number(l.suggested), stock: Number(l.stock_qty), daily: Number(l.daily_qty),
      })).sort((a, b) => b.qty - a.qty || a.item.name.localeCompare(b.item.name));
      body = (
        <>
          <div className="alert info">
            Предложение рассчитано на {report.cover_days} дн. продаж: средние закупки за 90 дней × {report.cover_days} − ваш остаток, вверх до целой коробки.
            {' '}<Link href="/catalog/pick?mode=stock">Ввести остатки заново</Link>
          </div>
          <ProposalForm contractId={contract.id} basis="stock" currency={cur} rows={rows}
            extraHead={<><th className="num">Остаток</th><th className="num hide-sm">Продажи в день</th><th className="num hide-sm">Хватит на</th></>}
            extraCells={(i) => {
              const r = rows[i];
              const days = r.daily > 0 ? Math.floor(r.stock / r.daily) : null;
              return <>
                <td className="num">{fmtQty(r.stock)}</td>
                <td className="num hide-sm">{r.daily > 0 ? fmtQty(Math.round(r.daily * 10) / 10) : '—'}</td>
                <td className="num hide-sm">{days === null ? '—' : <span className={days < 7 ? 'badge bad' : days < report.cover_days ? 'badge warn' : 'badge ok'}>{days} дн.</span>}</td>
              </>;
            }} />
        </>
      );
    } else {
      const sold = await soldQty(sql, user.tenant_id, 90, user.counterparty_id);
      const mine = catalog.filter((i) => sold.has(i.product_id));
      const showAll = sp.all === '1' || mine.length === 0;
      const list = showAll ? catalog : mine;
      body = (
        <form action={stockPick} className="card flush">
          <input type="hidden" name="contract_id" value={contract.id} />
          <div className="stack" style={{ gap: 10, padding: '14px 20px' }}>
            <p className="muted small" style={{ margin: 0 }}>
              Чтобы на полках не было out of stock: введите остатки на вашем складе — портал посчитает заказ на {settings.stock_cover_days} дн. продаж
              по вашим закупкам за последние 90 дней. Пустое поле — позицию не учитывать, 0 — товара нет.
            </p>
            <div className="row">
              <label className="field">Остатки вводятся в
                <select name="stock_unit" defaultValue="unit"><option value="unit">единицах товара</option><option value="box">коробках</option></select>
              </label>
              <span className="small muted">
                {showAll ? `Весь каталог (${catalog.length})` : `Товары, которые вы закупали за 90 дней (${mine.length}).`}
                {!showAll && <> <Link href="/catalog/pick?mode=stock&all=1">Показать весь каталог</Link></>}
              </span>
            </div>
          </div>
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Товар</th><th className="num hide-sm">Закупки за 90 дн.</th><th className="num">Остаток</th></tr></thead>
              <tbody>
                {list.map((i) => (
                  <tr key={i.product_id}>
                    <td>{i.name}<div className="small muted">{i.sku ? `арт. ${i.sku}` : ''}{i.pack_qty ? ` · ${fmtQty(i.pack_qty)} ${i.unit}/кор.` : ''}</div></td>
                    <td className="num hide-sm">{sold.has(i.product_id) ? `${fmtQty(sold.get(i.product_id)!)} ${i.unit}` : '—'}</td>
                    <td className="num"><input className="qty" name={`stock_${i.product_id}`} inputMode="decimal" placeholder="—" aria-label={`Остаток: ${i.name}`} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="row" style={{ padding: 16, borderTop: '1px solid var(--line)' }}>
            <button className="btn primary">Рассчитать заказ</button>
          </div>
        </form>
      );
    }
  }

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Подбор заказа</h1>
          <p className="muted" style={{ margin: 0 }}>Договор {contract.number} · цены на сегодня в {cur}</p>
        </div>
        <Link href="/catalog" className="btn">← В каталог</Link>
      </div>
      <Flash ok={sp.ok} error={sp.err} />
      <nav className="tabs" style={{ marginBottom: 0 }}>
        <Link href="/catalog/pick" aria-current={mode === 'budget' ? 'page' : undefined}>По сумме или тоннажу</Link>
        <Link href="/catalog/pick?mode=stock" aria-current={mode === 'stock' ? 'page' : undefined}>По остаткам</Link>
      </nav>
      {body}
    </div>
  );
}
