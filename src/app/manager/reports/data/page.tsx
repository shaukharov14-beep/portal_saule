import { clearHistory, mergeCounterparties, rebuildDailySales, toggleSalesExcluded, updateAnalyticsSettings, uploadHistory, uploadSalesReport } from '@/app/actions/analytics';
import { ConfirmButton } from '@/components/ConfirmButton';
import { Empty, Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { kzt, MONTHS_SHORT, num } from '@/lib/fmt';
import { todayKz } from '@/lib/money';
import { getSettings } from '@/lib/portal/analytics';
import { dailySellIn, productsWithoutWeight } from '@/lib/portal/dailysales';
import { exchangeConnected } from '@/lib/portal/manual';
import { REPORT_GUID_PREFIX } from '@/lib/portal/salesreport';
import { REPORT_ACCEPT, TABLE_ACCEPT } from '@/lib/tabular';

export default async function HistoryPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const today = todayKz();
  const year = Number(today.slice(0, 4));
  const shift = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const [days, connected, noWeight] = await Promise.all([
    dailySellIn(sql, user.tenant_id, shift(today, -13), today), exchangeConnected(sql, user.tenant_id),
    productsWithoutWeight(sql, user.tenant_id, shift(today, -90)),
  ]);
  const dmy = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
  const WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
  const SRC: Record<string, string> = { exchange: 'обмен 1С', report: 'отчёт файлом', month: 'отчёт по месяцу', none: '—' };
  const settings = await getSettings(sql, user.tenant_id);
  const loaded = await sql`
    select extract(year from month)::int as y, extract(month from month)::int as m,
           count(*)::int as cps, sum(weight_kg) as kg
    from sales_history where tenant_id = ${user.tenant_id}
    group by 1, 2 order by 1 desc, 2`;
  const years = [...new Set(loaded.map((r) => r.y as number))];
  const [span] = await sql`
    select min(month)::text as m1, max(month)::text as m2, count(distinct product_id)::int as skus, max(uploaded_at) as at
    from sales_lines where tenant_id = ${user.tenant_id}`;
  const cps = await sql`
    select cp.id, cp.name, cp.channel, cp.sales_excluded, cp.guid_1c like ${REPORT_GUID_PREFIX + '%'} as from_report,
           coalesce(sum(l.weight_kg), 0) as kg, coalesce(sum(l.amount), 0) as amount, count(distinct l.month)::int as months,
           (select string_agg(a.name, ', ') from counterparty_aliases a where a.counterparty_id = cp.id) as aliases
    from counterparties cp
    left join sales_lines l on l.counterparty_id = cp.id and l.tenant_id = cp.tenant_id
    where cp.tenant_id = ${user.tenant_id} and not cp.deleted
      and (cp.sales_excluded or exists (select 1 from sales_lines x where x.counterparty_id = cp.id))
    group by cp.id order by cp.sales_excluded, cp.channel nulls last, amount desc`;
  const mergeable = cps.filter((c) => c.from_report);

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Данные и план</h1>
          <p className="muted" style={{ margin: 0 }}>Продажи прошлых лет по контрагентам — база плана. Пока нет таблицы планов, план контрагенту на месяц = его факт того же месяца прошлого года + прирост.</p>
        </div>
      </div>
      <Flash ok={sp.ok} error={sp.err} />

      <section className="card">
        <h2>Правила расчёта</h2>
        <form action={updateAnalyticsSettings} className="form-grid">
          <input type="hidden" name="back" value="/manager/reports/data" />
          <label className="field">Прирост плана к прошлому году, %
            <input name="plan_growth_pct" inputMode="decimal" defaultValue={num(settings.plan_growth_pct, settings.plan_growth_pct % 1 ? 1 : 0)} required />
          </label>
          <label className="field" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input type="checkbox" name="amounts_include_vat" defaultChecked={settings.amounts_include_vat} />
            Суммы реализаций 1С в тенге включают НДС (вычитать по ставке товара)
          </label>
          <div><button className="btn">Сохранить</button></div>
        </form>
        <p className="small muted" style={{ marginBottom: 0 }}>Реализации в валюте (экспорт) считаются без НДС и пересчитываются в тенге по курсу из 1С на дату реализации.</p>
      </section>

      <section className="card flush">
        <h2>Sell-in по дням: последние 14 дней</h2>
        <p className="small muted" style={{ padding: '0 20px', margin: '-6px 0 8px' }}>
          Продажи дня приходят из 1С сами: каждая реализация (З-2), принятая по обмену, сразу попадает в отчёты.
          {connected ? ' ' : ' Сейчас 1С к порталу не обращается — дни заполняются только реализациями, внесёнными вручную, и отчётами файлом. '}
          Если за рабочий день пусто или цифры не сходятся с 1С — загрузите отчёт о реализации за эти дни ниже.
        </p>
        <div className="table-wrap"><table className="data">
          <thead><tr><th>День</th><th className="num">Тонн</th><th className="num">Сумма с НДС</th><th className="num">Клиентов</th><th className="num" title="Реализаций, пришедших по обмену">Реализаций</th><th>Источник</th></tr></thead>
          <tbody>
            {days.map((d) => {
              const wd = new Date(`${d.day}T00:00:00Z`).getUTCDay();
              const empty = d.kg === 0 && d.amount === 0 && d.source !== 'month';
              return (
                <tr key={d.day} style={empty && wd !== 0 ? { background: 'var(--warn-soft)' } : undefined}>
                  <td>{dmy(d.day)} <span className="small muted">{WD[wd]}</span></td>
                  <td className="num">{d.source === 'month' ? '—' : num(d.kg / 1000, 2)}</td>
                  <td className="num">{d.source === 'month' ? '—' : kzt(d.amount)}</td>
                  <td className="num">{d.source === 'month' ? '—' : d.clients}</td>
                  <td className="num">{d.docs || '—'}</td>
                  <td className="small">{SRC[d.source]}{d.source === 'month' && <span className="muted"> — по дням не разложено</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table></div>
        {noWeight.length > 0 && (
          <p className="small" style={{ padding: '8px 20px 0', color: 'var(--warn)' }}>
            У товаров нет веса — за 90 дней их сумма учтена, а тонны нет: {noWeight.map((p) => `${p.name} (${kzt(Number(p.amount))})`).join('; ')}.
            Вес нетто передаёт 1С с номенклатурой; можно заполнить в <a href="/manager/products/packaging">Товары → Упаковка</a>,
            затем пересобрать дни ниже.
          </p>
        )}
      </section>

      <section className="card">
        <h2>Ручной импорт: отчёт 1С о реализации</h2>
        <p className="muted" style={{ marginTop: 0 }}>
          Шлюз на случай сбоя обмена и для истории: «Отчёт о реализации товаров (услуг)» из 1С с группировками
          «Период <strong>день</strong> → Контрагент → Номенклатура» (для истории можно «Период месяц») и колонкой
          «Коэффициент пересчёта в кг», сохранённый как .xls или .xlsx. Портал разносит продажи по контрагентам и товарам,
          а недостающих контрагентов и товары добавляет в справочники.
        </p>
        <form action={uploadSalesReport} className="form-grid">
          <label className="field">Файл отчёта (.xls или .xlsx, до 4,4 МБ)
            <input type="file" name="file" accept={REPORT_ACCEPT} required />
          </label>
          <label className="field">Период в отчёте
            <select name="grain" defaultValue="auto">
              <option value="auto">определить по файлу</option>
              <option value="day">по дням</option>
              <option value="month">по месяцам</option>
            </select>
          </label>
          <label className="field">Отчёт за период с <span className="small muted">(по дням, необязательно)</span>
            <input type="date" name="from" max={today} />
          </label>
          <label className="field">по
            <input type="date" name="to" max={today} />
          </label>
          <div><button className="btn primary">Загрузить отчёт</button></div>
        </form>
        <ul className="small muted" style={{ margin: '12px 0 0', paddingLeft: 18 }}>
          <li>Берутся только позиции с коэффициентом пересчёта в кг; остальные (сырьё, аренда, выпечка без коэффициента) пропускаются.</li>
          <li>Вес единицы — из наименования («405 гр» → 0,405 кг), если его там нет — коэффициент 1С.</li>
          <li>Количество и сумма — с учётом возвратов; сумма с НДС. Без НДС для маржи: экспорт 0%, 2025 год — 12%, с 2026 — 16%.</li>
          <li>Отчёт по дням заменяет всё за свои дни — продажи обмена и прежние отчёты. Дни — с первого по последний день с продажами
            в файле; если указать период, закроются и дни без продаж внутри него (например, выходные).</li>
          <li>Дни, загруженные отчётом, обмен больше не перезаписывает: в отчёте есть возвраты, которых нет в реализациях.
            Вернуть дни обмену — кнопкой ниже.</li>
          <li>Отчёт по месяцам заменяет всё за свои месяцы; по дням такие месяцы не раскладываются. Чтобы сравнивать по дням
            прошлые периоды, загрузите их отчётом по дням (месяц — целиком).</li>
        </ul>
        {span?.m1 && (
          <p className="small" style={{ marginBottom: 0 }}>
            Загружено: {span.m1.slice(5, 7)}.{span.m1.slice(0, 4)} – {span.m2.slice(5, 7)}.{span.m2.slice(0, 4)}, товаров {span.skus}, контрагентов {cps.filter((c) => !c.sales_excluded).length}.
            {' '}<a href="/manager/reports">Открыть отчёт по ассортименту</a>
          </p>
        )}
        <form action={rebuildDailySales} className="form-grid" style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid var(--line)' }}>
          <div className="small muted" style={{ gridColumn: '1 / -1' }}>Пересобрать продажи за период из реализаций, пришедших по обмену (например, после того как 1С догрузила пропущенные дни).</div>
          <label className="field">С
            <input type="date" name="from" required max={today} defaultValue={shift(today, -6)} />
          </label>
          <label className="field">По
            <input type="date" name="to" required max={today} defaultValue={today} />
          </label>
          <label className="field" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input type="checkbox" name="drop_reports" />
            Снять загруженные отчёты за эти дни (вернуть обмену)
          </label>
          <div><button className="btn">Пересобрать</button></div>
        </form>
      </section>

      {cps.length > 0 && (
        <section className="card flush">
          <h2>Контрагенты в истории продаж</h2>
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Контрагент</th><th className="hide-sm">Группа в 1С</th><th className="num">Месяцев</th><th className="num">Тонн</th><th className="num">Сумма с НДС</th><th></th></tr></thead>
            <tbody>
              {cps.map((c) => (
                <tr key={c.id} style={c.sales_excluded ? { opacity: 0.6 } : undefined}>
                  <td>
                    <strong>{c.name}</strong>
                    {c.aliases && <div className="small muted">также: {c.aliases}</div>}
                    {c.sales_excluded && <div className="small muted">не учитывается в анализе продаж</div>}
                  </td>
                  <td className="hide-sm small">{c.channel ?? '—'}</td>
                  <td className="num">{c.months || '—'}</td>
                  <td className="num">{num(Number(c.kg) / 1000, 1)}</td>
                  <td className="num">{kzt(Number(c.amount))}</td>
                  <td className="num">
                    <form action={toggleSalesExcluded}>
                      <input type="hidden" name="id" value={c.id} />
                      <input type="hidden" name="exclude" value={c.sales_excluded ? '0' : '1'} />
                      {c.sales_excluded
                        ? <button className="btn small">Учитывать</button>
                        : <ConfirmButton className="btn small" title={`Не учитывать «${c.name}»?`} message="Продажи контрагента из загруженных отчётов будут удалены, следующие загрузки его пропустят." confirmLabel="Не учитывать">Не учитывать</ConfirmButton>}
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
          {mergeable.length > 0 && (
            <form action={mergeCounterparties} className="form-grid" style={{ padding: 16, borderTop: '1px solid var(--line)' }}>
              <div className="small muted" style={{ gridColumn: '1 / -1' }}>Один клиент под двумя наименованиями (например, сменил ТОО на ИП): продажи первого перейдут ко второму, и следующие отчёты пойдут туда же.</div>
              <label className="field">Прежнее наименование
                <select name="from" required defaultValue="">
                  <option value="" disabled>— выберите —</option>
                  {mergeable.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </label>
              <label className="field">Объединить с
                <select name="into" required defaultValue="">
                  <option value="" disabled>— выберите —</option>
                  {cps.filter((c) => !c.sales_excluded).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </label>
              <div><ConfirmButton className="btn" title="Объединить контрагентов?" message="Продажи прежнего наименования перейдут к выбранному контрагенту. Отменить нельзя." confirmLabel="Объединить">Объединить</ConfirmButton></div>
            </form>
          )}
        </section>
      )}

      <section className="card">
        <h2>Или: итоги по контрагентам без товаров</h2>
        <form action={uploadHistory} className="form-grid">
          <label className="field">Файл Excel (.xlsx) или CSV
            <input type="file" name="file" accept={TABLE_ACCEPT} required />
          </label>
          <label className="field">Год (если месяцы — колонками)
            <select name="year" defaultValue={String(year - 1)}>
              {[year, year - 1, year - 2, year - 3].map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
          </label>
          <label className="field">Вес в файле
            <select name="unit" defaultValue="tons">
              <option value="tons">в тоннах</option>
              <option value="kg">в килограммах</option>
            </select>
          </label>
          <div><button className="btn primary">Загрузить</button></div>
        </form>
        <div className="small muted" style={{ marginTop: 12 }}>
          <p style={{ margin: '0 0 6px' }}>Подходят две формы таблицы, заголовки — в первой строке:</p>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            <li><strong>Контрагент | январь | февраль | … | декабрь</strong> — вес за каждый месяц выбранного года (как лист «аналитика по Дистрам»);</li>
            <li><strong>Контрагент | Месяц | Вес | Сумма</strong> — по строке на месяц (месяц как «2025-03» или «03.2025»; сумма в ₸ без НДС — необязательно).</li>
          </ul>
          <p style={{ margin: '6px 0 0' }}>Контрагент ищется по БИН или по наименованию как в 1С; ненайденные строки перечислятся после загрузки. Повторная загрузка заменяет месяц контрагента. Если месяц загружен здесь, он важнее реализаций из 1С за тот же месяц — так можно внести и текущий год до запуска обмена.</p>
        </div>
      </section>

      <section className="card flush">
        <h2>Что загружено</h2>
        {years.length === 0 ? <Empty>Истории пока нет — план будет нулевым, пока нет продаж прошлого года.</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Год</th>{MONTHS_SHORT.map((m) => <th key={m} className="num">{m}</th>)}<th className="num">Итого, т</th><th></th></tr></thead>
            <tbody>
              {years.map((y) => {
                const ms = loaded.filter((r) => r.y === y);
                const total = ms.reduce((s, r) => s + Number(r.kg), 0);
                return (
                  <tr key={y}>
                    <td><strong>{y}</strong></td>
                    {MONTHS_SHORT.map((_, i) => {
                      const r = ms.find((x) => x.m === i + 1);
                      return <td key={i} className="num small" title={r ? `контрагентов: ${r.cps}` : undefined}>{r ? num(Number(r.kg) / 1000, 1) : '—'}</td>;
                    })}
                    <td className="num"><strong>{num(total / 1000, 1)}</strong></td>
                    <td className="num">
                      <form action={clearHistory}>
                        <input type="hidden" name="year" value={y} />
                        <ConfirmButton className="btn small danger" tone="danger" title={`Удалить историю за ${y} год?`} message="Загруженные продажи за этот год будут удалены. Реализации из 1С не затрагиваются." confirmLabel="Удалить">Удалить</ConfirmButton>
                      </form>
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
