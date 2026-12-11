import { clearHistory, updateAnalyticsSettings, uploadHistory } from '@/app/actions/analytics';
import { ConfirmButton } from '@/components/ConfirmButton';
import { Empty, Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { MONTHS_SHORT, num } from '@/lib/fmt';
import { todayKz } from '@/lib/money';
import { getSettings } from '@/lib/portal/analytics';
import { TABLE_ACCEPT } from '@/lib/tabular';

export default async function HistoryPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const year = Number(todayKz().slice(0, 4));
  const settings = await getSettings(sql, user.tenant_id);
  const loaded = await sql`
    select extract(year from month)::int as y, extract(month from month)::int as m,
           count(*)::int as cps, sum(weight_kg) as kg
    from sales_history where tenant_id = ${user.tenant_id}
    group by 1, 2 order by 1 desc, 2`;
  const years = [...new Set(loaded.map((r) => r.y as number))];

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>История продаж и план</h1>
          <p className="muted" style={{ margin: 0 }}>Продажи прошлых лет по контрагентам — база плана. Пока нет таблицы планов, план контрагенту на месяц = его факт того же месяца прошлого года + прирост.</p>
        </div>
      </div>
      <Flash ok={sp.ok} error={sp.err} />

      <section className="card">
        <h2>Правила расчёта</h2>
        <form action={updateAnalyticsSettings} className="form-grid">
          <input type="hidden" name="back" value="/manager/history" />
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

      <section className="card">
        <h2>Загрузить продажи прошлых периодов</h2>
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
