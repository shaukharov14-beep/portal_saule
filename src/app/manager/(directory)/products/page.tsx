import Link from 'next/link';
import { createPriceItem, togglePriceItem, updateBasePrices, uploadPriceList } from '@/app/actions/pricing';
import { Empty, Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtDate, fmtDateTime, todayKz } from '@/lib/money';
import { channelPrice, channelSums, loadChannels, loadMatrix, recentPricingLog } from '@/lib/portal/pricing';
import { TABLE_ACCEPT } from '@/lib/tabular';

// Загрузка прайса идёт из этой страницы: даём функции на Vercel больше времени, чем 10 с по умолчанию.
export const maxDuration = 60;

const price = (v: number | null) => (v === null ? '—' : v.toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 2 }));
const pctText = (v: number) => v.toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + '%';

/**
 * Ассортимент и цены: базовая цена завода (БЦЗ) и цены по каналам сбыта на выбранную дату.
 * Видят только сотрудники фабрики. Цены 1С не меняются — у каналов, связанных с типом цен 1С, видно расхождение.
 */
export default async function PricesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const today = todayKz();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(sp.date ?? '') ? sp.date! : today;
  const edit = sp.edit === '1';
  const showInactive = sp.all === '1';
  const q = (sp.q ?? '').trim().toLowerCase();

  const channels = await loadChannels(sql, user.tenant_id);
  const all = await loadMatrix(sql, user.tenant_id, date, channels, showInactive || edit);
  const rows = q ? all.filter((r) => r.name.toLowerCase().includes(q)) : all;
  const log = await recentPricingLog(sql, user.tenant_id, 12);
  const unlinked = all.filter((r) => r.active && !r.product_id).length;
  const params = (extra: Record<string, string>) => {
    const p = new URLSearchParams({ ...(date !== today ? { date } : {}), ...(q ? { q: sp.q!.trim() } : {}), ...(showInactive ? { all: '1' } : {}), ...extra });
    const s = p.toString();
    return '/manager/products' + (s ? `?${s}` : '');
  };
  const back = params(edit ? { edit: '1' } : {});

  const sums = channels.map((c) => ({ c, s: channelSums(c.items) }));

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Ассортимент и цены</h1>
          <p className="muted" style={{ margin: 0, maxWidth: 820 }}>
            Базовая цена завода (БЦЗ) — минимум, ниже которого завод не продаёт. Цена канала = БЦЗ × (1 + надбавки) ÷ (1 − заложенные %):
            расходы канала закладываются в цену обратным счётом, поэтому после них завод получает не меньше БЦЗ с надбавками.
            Статьи каналов — во вкладке <Link href="/manager/products/channels">«Каналы и расчёт цены»</Link>. Раздел видят только сотрудники фабрики.
          </p>
        </div>
      </div>
      <Flash ok={sp.ok} error={sp.err} />

      <form className="row" method="get">
        <label className="row small" style={{ gap: 6 }}>Цены на
          <input type="date" name="date" defaultValue={date} />
        </label>
        <input name="q" defaultValue={sp.q ?? ''} placeholder="Наименование" style={{ minWidth: 220 }} />
        <label className="row small" style={{ gap: 6 }}><input type="checkbox" name="all" value="1" defaultChecked={showInactive} /> с выведенными</label>
        <button className="btn">Показать</button>
        {(date !== today || q || showInactive) && <Link href="/manager/products" className="small">сбросить</Link>}
        <span style={{ flex: 1 }} />
        {all.length > 0 && (edit
          ? <Link className="btn" href={params({})}>Закончить правку</Link>
          : <Link className="btn primary" href={params({ edit: '1' })}>Изменить базовые цены</Link>)}
      </form>

      {all.length > 0 && unlinked > 0 && (
        <div className="alert info row" style={{ justifyContent: 'space-between' }}>
          <span>Не связано с товарами отчёта 1С: {unlinked} из {all.filter((r) => r.active).length}. Такие позиции не попадают в каталог заказов.</span>
          <Link className="btn small" href="/manager/products/match">Сверить с отчётом 1С</Link>
        </div>
      )}

      <form action={updateBasePrices} className="card flush">
        <input type="hidden" name="back" value={back} />
        {rows.length === 0 ? (
          <Empty>{all.length === 0 ? 'Ассортимент пуст — загрузите прайс-лист ниже или добавьте позицию.' : 'Ничего не найдено.'}</Empty>
        ) : (
          <div className="table-wrap">
            <table className="data prices">
              <thead>
                <tr>
                  <th rowSpan={2}>№</th>
                  <th rowSpan={2}>Наименование</th>
                  <th rowSpan={2} className="hide-sm">Ед.</th>
                  <th rowSpan={2} className="num">БЦЗ, ₸</th>
                  {sums.map(({ c, s }) => (
                    <th key={c.id} colSpan={s.invoice > 0 ? 2 : 1} className="num ch-head" title={c.name}>
                      <Link href={`/manager/products/channels/${c.id}`}>{c.code}</Link>
                      <div className="small muted" style={{ fontWeight: 400 }}>
                        {s.markup > 0 && `+${pctText(s.markup)} `}{s.share > 0 && `÷ ${pctText(s.share)}`}
                      </div>
                    </th>
                  ))}
                  {edit && <th rowSpan={2} />}
                </tr>
                <tr>
                  {sums.map(({ c, s }) => s.invoice > 0
                    ? [<th key={c.id + 'l'} className="num small">прайс</th>, <th key={c.id + 'i'} className="num small">в накл. −{pctText(s.invoice)}</th>]
                    : <th key={c.id + 'l'} className="num small">прайс</th>)}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, n) => (
                  <tr key={r.id} className={r.active ? undefined : 'muted'}>
                    <td className="muted small">{n + 1}</td>
                    <td className="name">
                      {r.name}
                      {!r.active && <> <span className="badge">выведена</span></>}
                      {r.active && !r.product_id && <> <Link href="/manager/products/match" className="badge warn" title="Не связана с товаром из отчёта 1С — в каталог заказов не попадает">нет в 1С</Link></>}
                      {r.next_base !== null && <div className="small muted">с {fmtDate(r.next_from)}: БЦЗ {price(r.next_base)} ₸</div>}
                    </td>
                    <td className="hide-sm muted">{r.unit}</td>
                    <td className="num">
                      {edit
                        ? <input className="qty" name={`base_${r.id}`} inputMode="decimal" defaultValue={r.base ?? ''} aria-label={`БЦЗ: ${r.name}`} style={{ width: 90 }} />
                        : <strong>{price(r.base)}</strong>}
                    </td>
                    {sums.map(({ c, s }) => {
                      const p = r.base === null ? null : channelPrice(r.base, c.items, c.round_to);
                      const onec = r.onec[c.id];
                      const shown = p ? (s.invoice > 0 ? p.invoice : p.list) : null;
                      const diff = onec !== null && onec !== undefined && shown !== null && Math.abs(onec - shown) > Math.max(0.01, shown * 0.005);
                      const cell = (v: number | null, key: string, compare: boolean) => (
                        <td key={key} className="num">
                          {price(v)}
                          {compare && diff && <div className="small" style={{ color: 'var(--warn)' }} title={`Цена в 1С по типу «${c.price_type_name}»`}>1С: {price(onec!)}</div>}
                        </td>
                      );
                      return s.invoice > 0
                        ? [cell(p?.list ?? null, c.id + 'l', false), cell(p?.invoice ?? null, c.id + 'i', true)]
                        : cell(p?.list ?? null, c.id + 'l', true);
                    })}
                    {edit && (
                      <td>
                        <button className="btn small" formAction={togglePriceItem} name="toggle" value={`${r.id}:${r.active ? 0 : 1}`}>
                          {r.active ? 'Вывести' : 'Вернуть'}
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {edit && rows.length > 0 && (
          <div className="row" style={{ padding: 16, borderTop: '1px solid var(--line)' }}>
            <label className="row small" style={{ gap: 6 }}>Новые цены действуют с
              <input type="date" name="valid_from" required defaultValue={today} />
            </label>
            <button className="btn primary">Сохранить изменения</button>
            <span className="small muted">Сохраняются только изменённые цены; прежние остаются в истории. Цены каналов пересчитаются сами.</span>
          </div>
        )}
      </form>
      {channels.some((c) => c.price_type_id) && (
        <p className="small muted" style={{ margin: 0 }}>
          «1С: …» под ценой — у канала есть связанный тип цен 1С, и цена в 1С отличается от расчёта больше чем на 0,5%. Портал цены в 1С не меняет.
        </p>
      )}

      <div className="grid-2" style={{ display: 'grid', gap: 20, gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))' }}>
        <section className="card">
          <h2>Загрузить прайс-лист</h2>
          <form action={uploadPriceList} className="stack" style={{ gap: 12 }}>
            <label className="field">Файл Excel (.xlsx) или CSV
              <input type="file" name="file" accept={TABLE_ACCEPT} required />
            </label>
            <label className="field">Цены действуют с
              <input type="date" name="valid_from" required defaultValue={today} />
            </label>
            <div><button className="btn primary">Загрузить</button></div>
          </form>
          <p className="small muted" style={{ margin: '12px 0 0' }}>
            Нужны колонки «Наименование» и «Базовая цена завода (БЦЗ)», «Ед. изм.» — по желанию; таблица ищется на любом листе.
            Новые названия добавляются в ассортимент, изменившиеся цены сохраняются с датой, порядок строк — как в файле.
            Цены каналов из файла не читаются: их считает портал по статьям каналов.
          </p>
        </section>

        <section className="card">
          <h2>Добавить позицию</h2>
          <form action={createPriceItem} className="stack" style={{ gap: 12 }}>
            <input type="hidden" name="back" value={back} />
            <label className="field">Наименование (как в 1С)
              <input name="name" required />
            </label>
            <div className="row">
              <label className="field">Ед. изм.
                <select name="unit" defaultValue="шт"><option>шт</option><option>кг</option><option>кор</option></select>
              </label>
              <label className="field">БЦЗ, ₸
                <input name="price" inputMode="decimal" required style={{ width: 120 }} />
              </label>
              <label className="field">Действует с
                <input type="date" name="valid_from" required defaultValue={today} />
              </label>
            </div>
            <div><button className="btn">Добавить</button></div>
          </form>
        </section>
      </div>

      <section className="card flush">
        <h2>Последние изменения</h2>
        {log.length === 0 ? <Empty>Изменений пока не было.</Empty> : (
          <div className="table-wrap"><table className="data">
            <tbody>
              {log.map((l, i) => (
                <tr key={i}>
                  <td className="small muted" style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(l.created_at)}</td>
                  <td>{l.summary}</td>
                  <td className="small muted hide-sm">{l.full_name ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
        <p className="small muted" style={{ padding: '0 20px 16px', margin: 0 }}>Журнал — основа будущих уведомлений партнёров об изменении цен.</p>
      </section>
    </div>
  );
}
