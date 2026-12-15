import Link from 'next/link';
import { addFromReport, linkPriceItems, matchPriceItems } from '@/app/actions/pricing';
import { Empty, Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { MONTHS_SHORT } from '@/lib/fmt';
import { todayKz } from '@/lib/money';
import { loadReportMatch } from '@/lib/portal/pricing';

const month = (m: string | null) => (m ? `${MONTHS_SHORT[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}` : '—');
const tons = (kg: number) => (kg / 1000).toLocaleString('ru-RU', { maximumFractionDigits: 1 });

/**
 * Сверка ассортимента прайса с «Отчётом о реализации товаров» 1С: каталог в заказах — это позиции прайса,
 * связанные с товаром из отчёта. Здесь связываются несвязанные и добавляются товары отчёта, которых нет в прайсе.
 */
export default async function MatchPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const { rows, candidates, missing, fromReport } = await loadReportMatch(db(), user.tenant_id);
  const today = todayKz();
  const ok = rows.filter((r) => r.in_report);
  const bad = rows.filter((r) => !r.in_report);
  const sold = missing.filter((m) => m.kg > 0);
  const options = [...candidates].sort((a, b) => a.name.localeCompare(b.name, 'ru'));

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Сверка с отчётом 1С</h1>
          <p className="muted" style={{ margin: 0, maxWidth: 820 }}>
            В заказах клиент видит позиции прайса, связанные с товаром из загруженного «Отчёта о реализации товаров» 1С,
            под названием как в 1С. Несвязанные позиции в каталог не попадают. После изменения связей ассортимент
            опубликованных каталогов обновляется сам; цены прежних позиций не меняются.
          </p>
        </div>
      </div>
      <Flash ok={sp.ok} error={sp.err} />

      {!fromReport && (
        <div className="alert warn">
          Отчёт 1С ещё не загружен — связывать не с чем, ниже показаны все товары справочника.
          Загрузите отчёт в <Link href="/manager/reports/data">«Отчёты → Данные и план»</Link>.
        </div>
      )}

      <div className="row" style={{ gap: 24 }}>
        <span>Позиций прайса: <strong>{rows.length}</strong></span>
        <span>совпадают с отчётом: <strong>{ok.length}</strong></span>
        <span>без пары: <strong style={{ color: bad.length ? 'var(--warn)' : undefined }}>{bad.length}</strong></span>
        <span>товаров отчёта нет в прайсе: <strong style={{ color: sold.length ? 'var(--warn)' : undefined }}>{sold.length}</strong>
          {missing.length > sold.length && <span className="muted small"> (+{missing.length - sold.length} без продаж за 12 мес.)</span>}
        </span>
        <span style={{ flex: 1 }} />
        <form action={matchPriceItems}>
          <input type="hidden" name="back" value="/manager/products/match" />
          <button className="btn">Связать автоматически</button>
        </form>
      </div>

      <form action={linkPriceItems} className="card flush">
        <h2 style={{ padding: '16px 20px 0' }}>Позиции прайса → товар 1С</h2>
        <p className="small muted" style={{ padding: '0 20px', margin: '4px 0 12px' }}>
          Автоматически связываются названия, совпадающие без «П-КФС», кавычек, единиц («405гр» = «405 г») и порядка слов.
          Остальные выберите вручную — первыми в списке идут похожие. «— не связана —» убирает позицию из каталога.
        </p>
        {rows.length === 0 ? <Empty>Прайс пуст — загрузите его во вкладке <Link href="/manager/products">«Ассортимент и цены»</Link>.</Empty> : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>№</th><th>Позиция прайса</th><th>Товар из отчёта 1С</th></tr></thead>
              <tbody>
                {[...bad, ...ok].map((r, n) => {
                  const sugg = new Set(r.suggestions.map((s) => s.id));
                  return (
                    <tr key={r.id}>
                      <td className="muted small">{n + 1}</td>
                      <td className="name">
                        {r.name}
                        {!r.in_report && <> <span className="badge warn">{r.product_id ? 'товара нет в отчёте' : 'нет пары'}</span></>}
                      </td>
                      <td>
                        <select name={`link_${r.id}`} defaultValue={r.product_id ?? ''} style={{ maxWidth: 460, width: '100%' }} aria-label={`Товар 1С для «${r.name}»`}>
                          <option value="">— не связана —</option>
                          {r.product_id && !candidates.some((c) => c.id === r.product_id) && <option value={r.product_id}>{r.product_name}</option>}
                          {r.suggestions.length > 0 && (
                            <optgroup label="Похожие">
                              {r.suggestions.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                            </optgroup>
                          )}
                          <optgroup label="Все товары отчёта">
                            {options.filter((c) => !sugg.has(c.id)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                          </optgroup>
                        </select>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {rows.length > 0 && (
          <div className="row" style={{ padding: 16, borderTop: '1px solid var(--line)' }}>
            <button className="btn primary">Сохранить связи</button>
          </div>
        )}
      </form>

      <section className="card flush">
        <h2 style={{ padding: '16px 20px 0' }}>Есть в отчёте 1С, нет в прайсе</h2>
        <p className="small muted" style={{ padding: '0 20px', margin: '4px 0 12px' }}>
          Чтобы товар появился в заказах, задайте базовую цену завода — позиция добавится в прайс под названием из 1С и сразу свяжется.
          Если товар есть в прайсе под другим названием — выберите его в таблице выше. Сверху — что продавалось больше за последние 12 месяцев отчёта.
        </p>
        {missing.length === 0 ? <Empty>Весь ассортимент отчёта есть в прайсе.</Empty> : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Товар 1С</th><th className="num">Продано за 12 мес., т</th><th className="hide-sm">Последняя продажа</th><th>БЦЗ, ₸</th></tr></thead>
              <tbody>
                {missing.map((m) => (
                  <tr key={m.id} className={m.kg > 0 ? undefined : 'muted'}>
                    <td className="name">{m.name}</td>
                    <td className="num">{m.kg > 0 ? tons(m.kg) : '—'}</td>
                    <td className="hide-sm">{month(m.last_month)}</td>
                    <td>
                      <form action={addFromReport} className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                        <input type="hidden" name="product_id" value={m.id} />
                        <input type="hidden" name="valid_from" value={today} />
                        <input className="qty" name="price" inputMode="decimal" required placeholder="цена" style={{ width: 90 }} aria-label={`БЦЗ: ${m.name}`} />
                        <button className="btn small">В прайс</button>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
