import Link from 'next/link';
import { BarList } from '@/components/BarList';
import { ProductMonthTable } from '@/components/ProductMonthTable';
import { Empty } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { kzt, MONTHS_SHORT, num, pct, pctSigned } from '@/lib/fmt';
import {
  aggregate, dataSpan, growth, loadAssortment, monthEnd, pairMonths, partialMonths, series, NO_CHANNEL, NO_REGION, shiftMonth, val,
  type Agg, type Dim, type Metric, type Pair, type ProductInfo,
} from '@/lib/portal/assortment';

type SP = Record<string, string | undefined>;
const isMonth = (s?: string) => !!s && /^\d{4}-\d{2}$/.test(s);
const isDay = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const dLabel = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
const WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const daysCount = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;
const mLabel = (m: string) => `${MONTHS_SHORT[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const t = (kg: number) => `${num(kg / 1000, Math.abs(kg) < 10000 ? 2 : 1)} т`;

/** Отчёты: продажи по ассортименту — что продаём и кому, где позиции продаются лучше или хуже. */
export default async function ManagerReportsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const span = await dataSpan(sql, user.tenant_id);

  if (!span) {
    return (
      <div className="stack">
        <div className="page-head"><div><h1>Продажи по ассортименту</h1></div></div>
        <section className="card">
          <Empty>Продаж по товарам пока нет. Они приходят из 1С по обмену (реализации), а при сбое или для истории — загрузкой «Отчёта о реализации товаров» в разделе <Link href="/manager/reports/data">Отчёты → Данные и план</Link>.</Empty>
        </section>
      </div>
    );
  }

  // Период: по месяцам (по умолчанию последние 12 месяцев с данными, сравнение с теми же месяцами годом раньше)
  // или с даты по дату (по умолчанию с 1-го числа по последний день с продажами, без сравнения).
  const byDay = sp.p === 'day';
  const last = span.last.slice(0, 7);
  const dayTo = isDay(sp.to) ? sp.to! : span.lastDay;
  const dayFrom0 = isDay(sp.from) ? sp.from! : `${dayTo.slice(0, 7)}-01`;
  const dayFrom = dayFrom0 > dayTo ? dayTo : dayFrom0;
  const to = isMonth(sp.to) ? sp.to! : last;
  const fromDefault = shiftMonth(`${to}-01`, -11).slice(0, 7);
  const from0 = isMonth(sp.from) ? sp.from! : fromDefault < span.first.slice(0, 7) ? span.first.slice(0, 7) : fromDefault;
  const from = from0 > to ? to : from0;
  // Период в днях для запросов.
  const rFrom = byDay ? dayFrom : `${from}-01`;
  const rTo = byDay ? dayTo : monthEnd(`${to}-01`);
  const cmp = !byDay;
  const nDays = daysCount(rFrom, rTo);
  // Ряд в карточке товара и клиента: по дням, если период до трёх месяцев, иначе по месяцам.
  const step: 'day' | 'month' = byDay && nDays <= 92 ? 'day' : 'month';
  const metric: Metric = sp.m === 'amount' ? 'amount' : 'kg';
  const dim: Dim = sp.dim === 'region' ? 'region' : 'channel';
  const view = sp.view === 'clients' ? 'clients' : sp.view === 'matrix' ? 'matrix' : 'products';
  const fChannel = sp.channel || '';
  const fRegion = sp.region || '';

  const data = await loadAssortment(sql, user.tenant_id, rFrom, rTo,
    cmp ? { from: shiftMonth(`${from}-01`, -12), to: monthEnd(shiftMonth(`${to}-01`, -12)) } : undefined);
  const cut = byDay ? await partialMonths(sql, user.tenant_id, rFrom, rTo) : [];
  const channels = [...new Set([...data.cps.values()].map((c) => c.channel))].sort();
  const regions = [...new Set([...data.cps.values()].map((c) => c.region))].sort();
  const inScope = (p: Pair) => {
    const c = data.cps.get(p.cp);
    if (!c) return false;
    return (!fChannel || c.channel === fChannel) && (!fRegion || c.region === fRegion);
  };
  const pairs = data.pairs.filter(inScope);
  const total = pairs.reduce((s, p) => s + val(p, metric), 0);
  const totalPrev = pairs.reduce((s, p) => s + (metric === 'kg' ? p.pkg : p.pamount), 0);
  const activeCps = new Set(pairs.filter((p) => p.kg > 0 || p.amount > 0).map((p) => p.cp));
  const totalKg = pairs.reduce((s, p) => s + p.kg, 0);
  const totalAmount = pairs.reduce((s, p) => s + p.amount, 0);

  const base: SP = { p: byDay ? 'day' : undefined, from: byDay ? dayFrom : from, to: byDay ? dayTo : to, m: metric, dim, view, channel: fChannel || undefined, region: fRegion || undefined };
  const href = (o: SP) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...base, ...o })) if (v) q.set(k, v);
    return `/manager/reports?${q}`;
  };
  const productOptions = [...[...data.products.values()].reduce((m, p) => {
    const l = m.get(p.category) ?? [];
    l.push(p);
    return m.set(p.category, l);
  }, new Map<string, ProductInfo[]>())]
    .sort(([a], [b]) => a.localeCompare(b, 'ru'))
    .map(([c, l]) => [c, l.sort((a, b) => a.name.localeCompare(b.name, 'ru'))] as const);
  const fmtV = (v: number) => (metric === 'kg' ? t(v) : kzt(v));
  const months = byDay ? [] : monthsBetween(from, to);
  const prevLabel = `${mLabel(shiftMonth(`${from}-01`, -12))} – ${mLabel(shiftMonth(`${to}-01`, -12))}`;
  const periodWord = byDay ? `за ${nDays} дн.` : `за ${months.length} мес.`;
  const growthCell = (a: { kg: number; amount: number; pkg: number; pamount: number }) =>
    val(a, metric) > 0 && growth(a, metric) === null ? 'новый' : val(a, metric) <= 0 ? 'перестал' : pctSigned(growth(a, metric));

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Продажи по ассортименту</h1>
          <p className="muted" style={{ margin: 0 }}>
            {byDay ? (
              <>Sell-in с завода по дням: {dLabel(dayFrom)} – {dLabel(dayTo)} ({nDays} дн.). Суммы с НДС. Последний день с продажами — {dLabel(span.lastDay)}.</>
            ) : (
              <>Sell-in с завода: {mLabel(from)} – {mLabel(to)} ({months.length} мес.). Суммы с НДС, с учётом возвратов.
                Сравнение — с теми же месяцами годом раньше ({prevLabel}).</>
            )}
          </p>
        </div>
      </div>

      <section className="card">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
        <h2 style={{ margin: 0 }}>Фильтры</h2>
        <nav className="seg" aria-label="Период">
          <Link href={href({ p: undefined, from: undefined, to: undefined })} aria-current={!byDay ? 'page' : undefined}>По месяцам</Link>
          <Link href={href({ p: 'day', from: undefined, to: undefined })} aria-current={byDay ? 'page' : undefined}>С даты по дату</Link>
        </nav>
      </div>
      <form method="get" className="form-grid" style={{ alignItems: 'end', marginTop: 12 }}>
        {byDay && <input type="hidden" name="p" value="day" />}
        <input type="hidden" name="view" value={view} />
        <input type="hidden" name="m" value={metric} />
        <input type="hidden" name="dim" value={dim} />
        {sp.cp && <input type="hidden" name="cp" value={sp.cp} />}
        {byDay ? (
          <>
            <label className="field">С даты
              <input type="date" name="from" defaultValue={dayFrom} min={span.first} />
            </label>
            <label className="field">По дату
              <input type="date" name="to" defaultValue={dayTo} min={span.first} />
            </label>
          </>
        ) : (
          <>
            <label className="field">С месяца
              <input type="month" name="from" defaultValue={from} min={span.first.slice(0, 7)} max={last} />
            </label>
            <label className="field">По месяц
              <input type="month" name="to" defaultValue={to} min={span.first.slice(0, 7)} max={last} />
            </label>
          </>
        )}
        <label className="field">Группа покупателей
          <select name="channel" defaultValue={fChannel}>
            <option value="">Все</option>
            {channels.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label className="field">Регион
          <select name="region" defaultValue={fRegion}>
            <option value="">Все</option>
            {regions.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label className="field">Товар
          <select name="product" defaultValue={sp.product && data.products.has(sp.product) ? sp.product : ''}>
            <option value="">Все товары</option>
            {productOptions.map(([cat, list]) => (
              <optgroup key={cat} label={cat}>
                {list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <div><button className="btn">Показать</button></div>
      </form>
      {cut.length > 0 && (
        <p className="small" style={{ marginBottom: 0, color: 'var(--warn)' }}>
          За {cut.map((m) => mLabel(m)).join(', ')} продажи загружены только по месяцу и в выбранные даты не попали.
          Чтобы считать по дням, загрузите за эти месяцы отчёт 1С по дням в разделе <Link href="/manager/reports/data">Данные и план</Link>.
        </p>
      )}
      </section>

      <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
        <nav className="seg" aria-label="Что показать">
          <Link href={href({ view: 'products', cp: undefined, product: undefined })} aria-current={view === 'products' && !sp.cp && !sp.product ? 'page' : undefined}>Товары</Link>
          <Link href={href({ view: 'clients', cp: undefined, product: undefined })} aria-current={view === 'clients' && !sp.cp && !sp.product ? 'page' : undefined}>Клиенты</Link>
          <Link href={href({ view: 'matrix', cp: undefined, product: undefined })} aria-current={view === 'matrix' && !sp.cp && !sp.product ? 'page' : undefined}>Товары × {dim === 'region' ? 'регионы' : 'группы'}</Link>
        </nav>
        <nav className="seg" aria-label="Мера">
          <Link href={href({ m: 'kg' })} aria-current={metric === 'kg' ? 'page' : undefined}>Тонны</Link>
          <Link href={href({ m: 'amount' })} aria-current={metric === 'amount' ? 'page' : undefined}>Сумма с НДС</Link>
        </nav>
        <nav className="seg" aria-label="Разрез">
          <Link href={href({ dim: 'channel' })} aria-current={dim === 'channel' ? 'page' : undefined}>По группам 1С</Link>
          <Link href={href({ dim: 'region' })} aria-current={dim === 'region' ? 'page' : undefined}>По регионам</Link>
        </nav>
      </div>

      <div className="tiles">
        <div className="tile"><div className="label">Объём</div><div className="value">{t(totalKg)}</div>
          <div className="hint">{cmp && metric === 'kg' && totalPrev > 0 ? `${pctSigned(total / totalPrev - 1)} к прошлому году` : periodWord}</div></div>
        <div className="tile"><div className="label">Сумма с НДС</div><div className="value">{kzt(totalAmount)}</div>
          <div className="hint">{cmp && metric === 'amount' && totalPrev > 0 ? `${pctSigned(total / totalPrev - 1)} к прошлому году` : totalKg > 0 ? `${num(totalAmount / totalKg)} ₸/кг` : '—'}</div></div>
        <div className="tile"><div className="label">Клиентов с покупками</div><div className="value">{activeCps.size}</div></div>
        <div className="tile"><div className="label">Товаров в продаже</div><div className="value">{new Set(pairs.filter((p) => p.kg > 0 || p.amount > 0).map((p) => p.product)).size}</div></div>
      </div>

      {sp.product && data.products.get(sp.product) ? (
        <ProductCard id={sp.product} />
      ) : sp.cp && data.cps.get(sp.cp) ? (
        <ClientCard id={sp.cp} />
      ) : view === 'clients' ? <Clients /> : view === 'matrix' ? <Matrix /> : <Products />}

      {dim === 'region' && regions.includes(NO_REGION) && (
        <p className="small muted">Регион берётся из анкеты контрагента (поле «Регион»). У кого он не заполнен — в строке «{NO_REGION}».</p>
      )}
    </div>
  );

  function SeriesBars({ rows }: { rows: { m: string; monthOnly: boolean; kg: number; amount: number }[] }) {
    return (
      <BarList caption={step === 'day' ? 'По дням' : 'По месяцам'} rows={rows.map((s) => ({
        key: s.m,
        label: step === 'day' ? (s.monthOnly ? `${mLabel(s.m)} (за месяц)` : `${s.m.slice(8, 10)}.${s.m.slice(5, 7)} ${WD[new Date(`${s.m}T00:00:00Z`).getUTCDay()]}`) : mLabel(s.m),
        bars: [{ value: metric === 'kg' ? s.kg : s.amount }],
        text: fmtV(metric === 'kg' ? s.kg : s.amount),
      }))} />
    );
  }

  // ───────── Товары ─────────
  async function Products() {
    const rows = aggregate(pairs, (p) => p.product, (p) => p.cp).filter((a) => a.kg || a.amount || a.pkg || a.pamount)
      .sort((a, b) => val(b, metric) - val(a, metric));
    const cats = aggregate(pairs, (p) => data.products.get(p.product)?.category ?? 'Прочее', (p) => p.product)
      .filter((a) => val(a, metric) > 0).sort((a, b) => val(b, metric) - val(a, metric));
    return (
      <>
        <section className="card">
          <h2>По группам товаров</h2>
          <BarList caption="Продажи по группам товаров" rows={cats.map((c) => ({
            key: c.key, label: c.key, sub: `${c.n} SKU`, bars: [{ value: val(c, metric) }],
            text: <>{fmtV(val(c, metric))} <span className="small muted">{pct(total ? val(c, metric) / total : null)}{cmp && <> · {pctSigned(growth(c, metric))}</>}</span></>,
          }))} />
        </section>
        <section className="card flush">
          <h2>Товары</h2>
          <ProductMonths rows={rows} />
        </section>
      </>
    );
  }

  async function ProductMonths({ rows }: { rows: Agg[] }) {
    if (!rows.length) return <Empty>Продаж за период нет.</Empty>;
    if (byDay) {
      return (
        <ProductMonthTable months={[]} metric={metric} plain
          rows={rows.map((r) => {
            const p = data.products.get(r.key);
            return {
              key: r.key, href: href({ product: r.key, cp: undefined }), name: p?.name ?? '—', category: p?.category ?? '',
              byMonth: [], tons: t(r.kg), amount: kzt(r.amount), share: pct(total ? val(r, metric) / total : null, 1), growth: '',
              clients: `${r.n} из ${activeCps.size}`, perKg: r.kg > 0 ? num(r.amount / r.kg) : '—',
            };
          })}
          totals={{ byMonth: [], tons: t(totalKg), amount: kzt(totalAmount), clients: String(activeCps.size),
            perKg: totalKg > 0 ? num(totalAmount / totalKg) : '—', growth: '' }} />
      );
    }
    const mList = months.map((m) => m.slice(0, 7));
    const mIdx = new Map(mList.map((m, i) => [m, i]));
    const byProduct = new Map<string, number[]>();
    const totalByMonth = mList.map(() => 0);
    for (const x of await pairMonths(sql, user.tenant_id, `${from}-01`, `${to}-01`)) {
      const c = data.cps.get(x.cp);
      if (!c || (fChannel && c.channel !== fChannel) || (fRegion && c.region !== fRegion)) continue;
      const i = mIdx.get(x.m);
      if (i === undefined) continue;
      const v = metric === 'kg' ? x.kg : x.amount;
      let arr = byProduct.get(x.product);
      if (!arr) byProduct.set(x.product, (arr = mList.map(() => 0)));
      arr[i] += v;
      totalByMonth[i] += v;
    }
    return (
      <ProductMonthTable months={mList} metric={metric}
        rows={rows.map((r) => {
          const p = data.products.get(r.key);
          const g = growth(r, metric);
          return {
            key: r.key, href: href({ product: r.key, cp: undefined }), name: p?.name ?? '—', category: p?.category ?? '',
            byMonth: byProduct.get(r.key) ?? mList.map(() => 0),
            tons: t(r.kg), amount: kzt(r.amount), share: pct(total ? val(r, metric) / total : null, 1),
            growth: val(r, metric) > 0 && g === null ? 'новый' : pctSigned(g),
            growthColor: g === null ? undefined : g < -0.1 ? 'var(--bad)' : g > 0.1 ? 'var(--ok)' : undefined,
            clients: `${r.n} из ${activeCps.size}`, perKg: r.kg > 0 ? num(r.amount / r.kg) : '—',
          };
        })}
        totals={{
          byMonth: totalByMonth, tons: t(totalKg), amount: kzt(totalAmount), clients: String(activeCps.size),
          perKg: totalKg > 0 ? num(totalAmount / totalKg) : '—',
          growth: totalPrev > 0 ? pctSigned(total / totalPrev - 1) : '—',
        }} />
    );
  }

  // ───────── Клиенты ─────────
  function Clients() {
    const rows = aggregate(pairs, (p) => p.cp, (p) => p.product).filter((a) => a.kg || a.amount || a.pkg || a.pamount)
      .sort((a, b) => val(b, metric) - val(a, metric));
    const dims = aggregate(pairs, (p) => dimOf(p.cp), (p) => p.cp).filter((a) => val(a, metric) > 0)
      .sort((a, b) => val(b, metric) - val(a, metric));
    return (
      <>
        <section className="card">
          <h2>{dim === 'region' ? 'По регионам' : 'По группам покупателей'}</h2>
          <BarList caption="Продажи по разрезу" rows={dims.map((c) => ({
            key: c.key, label: c.key, sub: `клиентов: ${c.n}`, bars: [{ value: val(c, metric) }],
            text: <>{fmtV(val(c, metric))} <span className="small muted">{pct(total ? val(c, metric) / total : null)}{cmp && <> · {pctSigned(growth(c, metric))}</>}</span></>,
          }))} />
        </section>
        <section className="card flush">
          <h2>Клиенты</h2>
          {rows.length === 0 ? <Empty>Продаж за период нет.</Empty> : (
            <div className="table-wrap"><table className="data">
              <thead><tr>
                <th>#</th><th>Клиент</th><th className="num">Тонн</th><th className="num">Сумма с НДС</th><th className="num">Доля</th>
                {cmp && <th className="num">К прошлому году</th>}<th className="num" title="Сколько разных товаров клиент купил за период">SKU</th>
              </tr></thead>
              <tbody>
                {rows.map((r, i) => {
                  const c = data.cps.get(r.key);
                  const g = growth(r, metric);
                  return (
                    <tr key={r.key}>
                      <td className="small muted">{i + 1}</td>
                      <td><Link href={href({ cp: r.key, product: undefined })}>{c?.name ?? '—'}</Link><div className="small muted">{c?.channel}{c && c.region !== NO_REGION ? ` · ${c.region}` : ''}</div></td>
                      <td className="num">{t(r.kg)}</td>
                      <td className="num">{kzt(r.amount)}</td>
                      <td className="num">{pct(total ? val(r, metric) / total : null, 1)}</td>
                      {cmp && <td className="num" style={{ color: g === null ? undefined : g < -0.1 ? 'var(--bad)' : g > 0.1 ? 'var(--ok)' : undefined }}>{val(r, metric) > 0 && g === null ? 'новый' : pctSigned(g)}</td>}
                      <td className="num">{r.n}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table></div>
          )}
        </section>
      </>
    );
  }

  function dimOf(cp: string) {
    const c = data.cps.get(cp);
    return (dim === 'region' ? c?.region : c?.channel) ?? (dim === 'region' ? NO_REGION : NO_CHANNEL);
  }

  // ───────── Матрица: товар × группа (регион) ─────────
  function Matrix() {
    const cols = aggregate(pairs, (p) => dimOf(p.cp), (p) => p.cp).filter((a) => val(a, metric) > 0)
      .sort((a, b) => val(b, metric) - val(a, metric));
    const top = aggregate(pairs, (p) => p.product, (p) => p.cp).filter((a) => val(a, metric) > 0)
      .sort((a, b) => val(b, metric) - val(a, metric)).slice(0, 40);
    const cell = new Map<string, Agg>();
    for (const a of aggregate(pairs, (p) => `${p.product}|${dimOf(p.cp)}`, (p) => p.cp)) cell.set(a.key, a);
    return (
      <section className="card flush">
        <h2>Топ-40 товаров по {dim === 'region' ? 'регионам' : 'группам покупателей'}</h2>
        <p className="small muted" style={{ padding: '0 20px', margin: '-6px 0 8px' }}>
          В ячейке — доля товара в продажах {dim === 'region' ? 'региона' : 'группы'} и сколько клиентов {dim === 'region' ? 'региона' : 'группы'} его берут.
          Товар с высокой долей в одной группе и низкой в другой — кандидат для MML и маркетинга.
        </p>
        <div className="table-wrap"><table className="data">
          <thead><tr>
            <th>Товар</th><th className="num">Всего</th>
            {cols.map((c) => <th key={c.key} className="num" title={c.key}>{c.key.length > 18 ? `${c.key.slice(0, 17)}…` : c.key}<div className="small muted">{fmtV(val(c, metric))} · {c.n} кл.</div></th>)}
          </tr></thead>
          <tbody>
            {top.map((r) => (
              <tr key={r.key}>
                <td><Link href={href({ product: r.key, cp: undefined })}>{data.products.get(r.key)?.name ?? '—'}</Link></td>
                <td className="num">{fmtV(val(r, metric))}</td>
                {cols.map((c) => {
                  const a = cell.get(`${r.key}|${c.key}`);
                  const share = a && val(c, metric) > 0 ? val(a, metric) / val(c, metric) : null;
                  return (
                    <td key={c.key} className="num" style={{ background: share ? `rgba(110, 183, 72, ${Math.min(0.45, share * 4)})` : undefined }}>
                      {a && val(a, metric) > 0 ? <>{pct(share, 1)}<div className="small muted">{a.n}/{c.n}</div></> : <span className="muted">—</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table></div>
      </section>
    );
  }

  // ───────── Карточка товара ─────────
  async function ProductCard({ id }: { id: string }) {
    const p = data.products.get(id)!;
    const mine = pairs.filter((x) => x.product === id);
    const byCp = aggregate(mine, (x) => x.cp, (x) => x.product).filter((a) => a.kg || a.amount || a.pkg || a.pamount)
      .sort((a, b) => val(b, metric) - val(a, metric));
    const buyers = new Set(byCp.filter((a) => a.kg > 0 || a.amount > 0).map((a) => a.key));
    const cpTotals = aggregate(pairs, (x) => x.cp, (x) => x.product);
    const notBuying = cpTotals.filter((a) => activeCps.has(a.key) && !buyers.has(a.key)).sort((a, b) => val(b, metric) - val(a, metric));
    const ser = await series(sql, user.tenant_id, rFrom, rTo, { product: id, cps: [...new Set(pairs.map((x) => x.cp))], step: step });
    const sum = aggregate(mine, () => 'x', (x) => x.cp)[0];
    return (
      <>
        <section className="card">
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
            <h2 style={{ margin: 0 }}>{p.name}</h2>
            <Link href={href({ product: undefined })} className="small">← ко всем</Link>
          </div>
          <p className="muted small">
            {p.category} · вес единицы {p.weight === null ? '—' : p.unit === 'кг' ? 'продаётся на кг' : `${num(p.weight, 3)} кг`}
            {sum && <> · {t(sum.kg)}, {kzt(sum.amount)}{cmp && <> · {pctSigned(growth(sum, metric))} к прошлому году</>} · клиентов {buyers.size} из {activeCps.size}</>}
          </p>
          <SeriesBars rows={ser} />
        </section>
        <section className="card flush">
          <h2>Кто покупает</h2>
          {byCp.length === 0 ? <Empty>За период товар не покупали.</Empty> : (
            <div className="table-wrap"><table className="data">
              <thead><tr><th>Клиент</th><th className="num">Тонн</th><th className="num">Сумма с НДС</th><th className="num">Доля</th>{cmp && <th className="num">К прошлому году</th>}</tr></thead>
              <tbody>{byCp.map((r) => {
                const c = data.cps.get(r.key);
                return (
                  <tr key={r.key}>
                    <td><Link href={href({ cp: r.key, product: undefined })}>{c?.name}</Link><div className="small muted">{c?.channel}{c && c.region !== NO_REGION ? ` · ${c.region}` : ''}</div></td>
                    <td className="num">{t(r.kg)}</td><td className="num">{kzt(r.amount)}</td>
                    <td className="num">{pct(sum && val(sum, metric) ? val(r, metric) / val(sum, metric) : null, 1)}</td>
                    {cmp && <td className="num">{growthCell(r)}</td>}
                  </tr>
                );
              })}</tbody>
            </table></div>
          )}
        </section>
        {notBuying.length > 0 && (
          <section className="card flush">
            <h2>Не берут этот товар</h2>
            <p className="small muted" style={{ padding: '0 20px', margin: '-6px 0 8px' }}>Клиенты с покупками за период, у которых этого товара нет. Сортировка — по их объёму.</p>
            <div className="table-wrap"><table className="data">
              <thead><tr><th>Клиент</th><th className="num">Их объём за период</th><th className="num">SKU у клиента</th></tr></thead>
              <tbody>{notBuying.map((r) => {
                const c = data.cps.get(r.key);
                return (
                  <tr key={r.key}>
                    <td><Link href={href({ cp: r.key, product: undefined })}>{c?.name}</Link><div className="small muted">{c?.channel}</div></td>
                    <td className="num">{fmtV(val(r, metric))}</td><td className="num">{r.n}</td>
                  </tr>
                );
              })}</tbody>
            </table></div>
          </section>
        )}
      </>
    );
  }

  // ───────── Карточка клиента ─────────
  async function ClientCard({ id }: { id: string }) {
    const c = data.cps.get(id)!;
    // Сравнение с группой клиента: доля товара у клиента против доли в его группе 1С (весь период, без фильтра региона).
    const peers = data.pairs.filter((x) => data.cps.get(x.cp)?.channel === c.channel);
    const peerCps = new Set(peers.filter((x) => x.kg > 0 || x.amount > 0).map((x) => x.cp));
    const peerTotal = peers.reduce((s, x) => s + val(x, metric), 0);
    const peerBy = new Map(aggregate(peers, (x) => x.product, (x) => x.cp).map((a) => [a.key, a]));
    const mine = data.pairs.filter((x) => x.cp === id);
    const rows = aggregate(mine, (x) => x.product, (x) => x.cp).filter((a) => a.kg || a.amount || a.pkg || a.pamount)
      .sort((a, b) => val(b, metric) - val(a, metric));
    const myTotal = rows.reduce((s, r) => s + val(r, metric), 0);
    const sum = aggregate(mine, () => 'x', (x) => x.product)[0];
    const has = new Set(rows.filter((r) => r.kg > 0 || r.amount > 0).map((r) => r.key));
    const gaps = [...peerBy.values()].filter((a) => !has.has(a.key) && val(a, metric) > 0)
      .sort((a, b) => val(b, metric) - val(a, metric)).slice(0, 30);
    const ser = await series(sql, user.tenant_id, rFrom, rTo, { cp: id, step });
    return (
      <>
        <section className="card">
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
            <h2 style={{ margin: 0 }}>{c.name}</h2>
            <Link href={href({ cp: undefined })} className="small">← ко всем</Link>
          </div>
          <p className="muted small">
            {c.channel} · {c.region}
            {sum && <> · {t(sum.kg)}, {kzt(sum.amount)}{cmp && <> · {pctSigned(growth(sum, metric))} к прошлому году</>} · SKU {has.size}</>}
            {' '}· <Link href={`/manager/sales/client/${id}`}>карточка в CRM</Link>
          </p>
          <SeriesBars rows={ser} />
        </section>
        <section className="card flush">
          <h2>Что берёт</h2>
          <p className="small muted" style={{ padding: '0 20px', margin: '-6px 0 8px' }}>«В группе» — доля товара в продажах группы «{c.channel}». Если у клиента доля заметно ниже — товар недобирает.</p>
          {rows.length === 0 ? <Empty>Продаж за период нет.</Empty> : (
            <div className="table-wrap"><table className="data">
              <thead><tr><th>Товар</th><th className="num">Тонн</th><th className="num">Сумма с НДС</th><th className="num">Доля у клиента</th><th className="num">В группе</th>{cmp && <th className="num">К прошлому году</th>}</tr></thead>
              <tbody>{rows.map((r) => {
                const peer = peerBy.get(r.key);
                const my = myTotal ? val(r, metric) / myTotal : null;
                const grp = peer && peerTotal ? val(peer, metric) / peerTotal : null;
                return (
                  <tr key={r.key}>
                    <td><Link href={href({ product: r.key, cp: undefined })}>{data.products.get(r.key)?.name}</Link></td>
                    <td className="num">{t(r.kg)}</td><td className="num">{kzt(r.amount)}</td>
                    <td className="num">{pct(my, 1)}</td>
                    <td className="num" style={{ color: my !== null && grp !== null && my < grp / 2 ? 'var(--bad)' : undefined }}>{pct(grp, 1)}</td>
                    {cmp && <td className="num">{growthCell(r)}</td>}
                  </tr>
                );
              })}</tbody>
            </table></div>
          )}
        </section>
        <section className="card flush">
          <h2>Нет в ассортименте клиента</h2>
          <p className="small muted" style={{ padding: '0 20px', margin: '-6px 0 8px' }}>Ходовые товары группы «{c.channel}», которые клиент за период не брал, — основа для MML.</p>
          {gaps.length === 0 ? <Empty>Клиент берёт все товары своей группы.</Empty> : (
            <div className="table-wrap"><table className="data">
              <thead><tr><th>Товар</th><th className="num">Доля в группе</th><th className="num">Берут в группе</th></tr></thead>
              <tbody>{gaps.map((a) => (
                <tr key={a.key}>
                  <td><Link href={href({ product: a.key, cp: undefined })}>{data.products.get(a.key)?.name}</Link></td>
                  <td className="num">{pct(peerTotal ? val(a, metric) / peerTotal : null, 1)}</td>
                  <td className="num">{a.n} из {peerCps.size}</td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </section>
      </>
    );
  }
}

function monthsBetween(from: string, to: string) {
  const out: string[] = [];
  for (let m = `${from}-01`; m <= `${to}-01` && out.length < 120; m = shiftMonth(m, 1)) out.push(m);
  return out;
}
