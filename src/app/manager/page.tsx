import Link from 'next/link';
import { SalesChart } from '@/components/SalesChart';
import { Empty, OrderBadge } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { kzt, MONTHS_FULL, num, pct, pctSigned, tone, tons } from '@/lib/fmt';
import { fmtDateTime, fmtMoney, todayKz } from '@/lib/money';
import { dashboardData, monthToDate, pipeline } from '@/lib/portal/analytics';

const STAGES: Record<string, string> = {
  submitted: 'Ждут подтверждения менеджера',
  needs_approval: 'На согласовании (лимит, просрочка)',
  confirmed: 'Подтверждены, ждут счёт из 1С',
  invoiced: 'Счёт выставлен, ждут отгрузки',
  unpaid: 'Отгружены, ждут оплаты',
};

export default async function ManagerHome({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const today = todayKz();
  const curYear = Number(today.slice(0, 4));
  const curMonth = Number(today.slice(5, 7));
  const year = Number(sp.y) >= 2020 && Number(sp.y) <= curYear ? Number(sp.y) : curYear;
  const maxMonth = year === curYear ? curMonth : 12;
  const through = Number(sp.m) >= 1 && Number(sp.m) <= maxMonth ? Number(sp.m) : maxMonth;

  const [d, stages, mtd] = await Promise.all([
    dashboardData(sql, user.tenant_id, year, through),
    pipeline(sql, user.tenant_id),
    monthToDate(sql, user.tenant_id, today.slice(0, 8) + '01'),
  ]);
  const waiting = await sql`
    select o.number, o.status, o.total, o.currency, o.created_at, o.approval_reason, cp.name as counterparty
    from orders o join counterparties cp on cp.id = o.counterparty_id
    where o.tenant_id = ${user.tenant_id} and o.status in ('submitted','needs_approval')
    order by o.created_at limit 50`;
  const errors = await sql`
    select o.number, o.exchange_error_code, o.exchange_error_message, cp.name as counterparty
    from orders o join counterparties cp on cp.id = o.counterparty_id
    where o.tenant_id = ${user.tenant_id} and o.status = 'confirmed' and o.exchange_error_code is not null
    order by o.updated_at desc limit 20`;
  const [last] = await sql`select max(created_at) as at from exchange_log where tenant_id = ${user.tenant_id}`;
  const [overdue] = await sql`
    select count(*)::int as n from balances where tenant_id = ${user.tenant_id} and overdue > 0`;
  const stale = !last.at || Date.now() - new Date(last.at).getTime() > 15 * 60_000;

  const t = d.totals;
  const period = through === 1 ? `январь ${year}` : `январь–${MONTHS_FULL[through - 1]} ${year}`;
  const inWork = stages.filter((s) => ['confirmed', 'invoiced'].includes(s.stage)).reduce((s, x) => s + x.kg, 0);
  const monthPlan = d.months[curMonth - 1]?.plan ?? 0;
  const forecast = mtd + inWork;
  const g = d.settings.plan_growth_pct;
  const noBase = t.base_year_kg === 0;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Дашборд</h1>
          <p className="muted" style={{ margin: 0 }}>Продажи, рентабельность и маркетинг за {period}. План — факт прошлого года +{num(g, g % 1 ? 1 : 0)}%.</p>
        </div>
        <form className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <select name="y" defaultValue={String(year)} aria-label="Год">
            {[curYear, curYear - 1, curYear - 2].map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
          <select name="m" defaultValue={String(through)} aria-label="По месяц">
            {MONTHS_FULL.map((m, i) => <option key={m} value={i + 1}>по {m}</option>)}
          </select>
          <button className="btn small">Показать</button>
        </form>
      </div>

      {t.kg > 0 && (
        <p className="lead">
          Отгружено <strong>{tons(t.kg)}</strong>
          {t.plan_pct !== null && <> — <strong className={tone(t.plan_pct, 0.95, 0.8)}>{pct(t.plan_pct)}</strong> плана</>}
          {t.yoy !== null && <> и <strong className={tone(t.yoy, 0, -0.05)}>{pctSigned(t.yoy)}</strong> к {year - 1} году</>}.
          {t.profitability !== null && <> Рентабельность продаж после маркетинга — <strong className={tone(t.profitability, 0.15, 0.05)}>{pct(t.profitability, 1)}</strong>.</>}
          {t.roi_fact !== null && <> Маркетинг {t.roi_fact >= 0 ? 'окупился' : 'не окупился'}: ROI <strong className={tone(t.roi_fact, 0.3, 0)}>{pctSigned(t.roi_fact)}</strong>.</>}
        </p>
      )}

      <div className="tiles tiles-6">
        <div className="tile">
          <div className="label">Sell-in, {period}</div>
          <div className="value">{tons(t.kg)}</div>
          <div className="hint">план {tons(t.plan_kg)}{t.plan_pct !== null && <> · <span className={tone(t.plan_pct, 0.95, 0.8)}>{pct(t.plan_pct)}</span></>} · к {year - 1}: <span className={tone(t.yoy, 0, -0.05)}>{pctSigned(t.yoy)}</span></div>
        </div>
        <div className="tile">
          <div className="label">Выручка без НДС</div>
          <div className="value">{kzt(t.revenue)}</div>
          <div className="hint">{t.kg_with_rev > 0 ? `${num(t.revenue / t.kg_with_rev)} ₸/кг` : '—'}{d.quality.hist_no_amount > 0 && ' · неполная: в истории нет сумм'}</div>
        </div>
        <div className={`tile ${t.cost_coverage !== null && t.cost_coverage < 0.9 ? 'warn' : ''}`}>
          <div className="label">Валовая маржа</div>
          <div className="value">{pct(t.margin_pct, 1)}</div>
          <div className="hint">{t.margin_pct === null ? <Link href="/manager/costs">загрузите себестоимость</Link> : <>{kzt(t.gross)} · себестоимость есть на {pct(t.cost_coverage)} выручки</>}</div>
        </div>
        <div className="tile">
          <div className="label">Маркетинг, потрачено</div>
          <div className="value">{kzt(t.mkt_fact)}</div>
          <div className="hint">бюджет на {year}: {kzt(t.mkt_year)} · <Link href="/manager/marketing">журнал</Link></div>
        </div>
        <div className="tile">
          <div className="label">Рентабельность продаж</div>
          <div className={`value ${tone(t.profitability, 0.15, 0.05)}`}>{pct(t.profitability, 1)}</div>
          <div className="hint">прибыль {kzt(t.margin_pct === null ? null : t.profit)} = маржа − маркетинг</div>
        </div>
        <div className="tile">
          <div className="label">ROI маркетинга</div>
          <div className={`value ${tone(t.roi_fact, 0.3, 0)}`}>{pctSigned(t.roi_fact)}</div>
          <div className="hint">по плану на год: <span className={tone(t.roi_plan, 0.3, 0)}>{pctSigned(t.roi_plan)}</span></div>
        </div>
      </div>

      <section className="card flush">
        <h2>Сейчас в работе</h2>
        <div className="tiles" style={{ padding: '0 18px 14px' }}>
          {year === curYear && (
            <div className={`tile ${monthPlan > 0 && forecast < monthPlan * 0.8 ? 'warn' : ''}`}>
              <div className="label">Прогноз на {MONTHS_FULL[curMonth - 1]}</div>
              <div className="value">{tons(forecast)}</div>
              <div className="hint">отгружено {tons(mtd)} + в работе {tons(inWork)}{monthPlan > 0 && <> · план {tons(monthPlan)} ({pct(forecast / monthPlan)})</>}</div>
            </div>
          )}
          <div className={`tile ${errors.length ? 'bad' : stale ? 'warn' : ''}`}>
            <div className="label">Обмен с 1С</div>
            <div className="value" style={{ fontSize: 17 }}>{last.at ? fmtDateTime(last.at) : 'ещё не было'}</div>
            <div className="hint">{errors.length ? `ошибок по заказам: ${errors.length}` : stale ? 'дольше 15 минут — проверьте регламентное задание' : 'норма: каждые 2 минуты'}</div>
          </div>
          <div className="tile">
            <div className="label">Контрагенты с просрочкой</div><div className="value">{overdue.n}</div>
            <div className="hint"><Link href="/manager/finance">финансы</Link></div>
          </div>
        </div>
        <div className="table-wrap"><table className="data">
          <thead><tr><th>Стадия заказа</th><th className="num">Заказов</th><th className="num">Тонн</th><th className="num">Сумма</th></tr></thead>
          <tbody>
            {stages.map((s) => (
              <tr key={s.stage} style={s.orders ? undefined : { opacity: 0.5 }}>
                <td>{STAGES[s.stage]}</td>
                <td className="num">{s.orders}</td>
                <td className="num">{s.orders ? num(s.kg / 1000, 1) : '—'}</td>
                <td className="num">{s.orders ? kzt(s.amount_kzt) : '—'}{s.no_rate > 0 && <span className="badge warn" title="Нет курса валюты из 1С"> без курса: {s.no_rate}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      </section>

      <section className="card">
        <h2>Sell-in по месяцам, т</h2>
        {d.months.every((x) => !x.fact && !x.base) ? <Empty>Продаж за {year} и {year - 1} пока нет: они появятся с реализациями из 1С или после загрузки <Link href="/manager/history">истории продаж</Link>.</Empty>
          : <SalesChart months={d.months} year={year} />}
      </section>

      <section className="card flush">
        <h2>Контрагенты: план, прирост, рентабельность и возврат на маркетинг</h2>
        {d.rows.length === 0 ? <Empty>Данных пока нет.</Empty> : (
          <div className="table-wrap"><table className="data dense">
            <thead>
              <tr>
                <th>Контрагент</th>
                <th className="num">План, т</th><th className="num">Факт, т</th><th className="num">% плана</th>
                <th className="num">Прирост к {year - 1}</th>
                <th className="num">Выручка</th><th className="num hide-sm">Маржа</th>
                <th className="num">Маркетинг</th><th className="num">Прибыль</th><th className="num">Рентаб.</th>
                <th className="num">ROI факт</th><th className="num hide-sm">ROI план {year}</th>
              </tr>
            </thead>
            <tbody>
              {d.rows.map((r) => (
                <tr key={r.id}>
                  <td><Link href={`/manager/clients/${r.id}`}>{r.name}</Link>{r.base_year_kg === 0 && <div className="small muted">нет продаж в {year - 1} — плана нет</div>}</td>
                  <td className="num">{num(r.plan_kg / 1000, 1)}</td>
                  <td className="num">{num(r.kg / 1000, 1)}</td>
                  <td className={`num ${tone(r.plan_pct, 0.95, 0.8)}`}>{pct(r.plan_pct)}</td>
                  <td className={`num ${r.base_kg ? tone(r.growth_kg, 0, -1) : ''}`}>{r.base_kg ? `${r.growth_kg >= 0 ? '+' : '−'}${num(Math.abs(r.growth_kg) / 1000, 1)} т` : '—'}</td>
                  <td className="num">{kzt(r.revenue)}</td>
                  <td className="num hide-sm" title={r.cost_coverage !== null && r.cost_coverage < 1 ? `себестоимость есть на ${pct(r.cost_coverage)} выручки` : undefined}>{pct(r.margin_pct, 1)}{r.cost_coverage !== null && r.cost_coverage < 0.9 && r.revenue > 0 ? '*' : ''}</td>
                  <td className="num">{r.mkt_fact ? kzt(r.mkt_fact) : '—'}{r.mkt_year > r.mkt_fact + 1 && <div className="small muted">год: {kzt(r.mkt_year)}</div>}</td>
                  <td className={`num ${r.profit !== null && r.profit < 0 ? 'tone-bad' : ''}`}>{kzt(r.profit)}</td>
                  <td className={`num ${tone(r.profitability, 0.15, 0.05)}`}>{pct(r.profitability, 1)}</td>
                  <td className={`num ${tone(r.roi_fact, 0.3, 0)}`}>{pctSigned(r.roi_fact)}</td>
                  <td className={`num hide-sm ${tone(r.roi_plan, 0.3, 0)}`}>{pctSigned(r.roi_plan)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>Итого</td>
                <td className="num">{num(t.plan_kg / 1000, 1)}</td><td className="num">{num(t.kg / 1000, 1)}</td>
                <td className="num">{pct(t.plan_pct)}</td>
                <td className="num">{t.base_kg ? `${t.kg >= t.base_kg ? '+' : '−'}${num(Math.abs(t.kg - t.base_kg) / 1000, 1)} т` : '—'}</td>
                <td className="num">{kzt(t.revenue)}</td><td className="num hide-sm">{pct(t.margin_pct, 1)}</td>
                <td className="num">{kzt(t.mkt_fact)}</td><td className="num">{kzt(t.margin_pct === null ? null : t.profit)}</td>
                <td className="num">{pct(t.profitability, 1)}</td><td className="num">{pctSigned(t.roi_fact)}</td><td className="num hide-sm">{pctSigned(t.roi_plan)}</td>
              </tr>
            </tfoot>
          </table></div>
        )}
        <details className="small muted" style={{ padding: '10px 18px 14px' }}>
          <summary>Как считается</summary>
          <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
            <li><strong>План</strong> — факт контрагента за те же месяцы {year - 1} года +{num(g, g % 1 ? 1 : 0)}%. Новый контрагент без продаж в прошлом году плана не имеет.</li>
            <li><strong>Выручка</strong> — реализации из 1С в тенге без НДС (валюта — по курсу на дату реализации); за месяцы из загруженной истории — сумма из файла.</li>
            <li><strong>Маржа</strong> = (выручка − себестоимость) / выручка по реализациям, где у товаров есть себестоимость. * — себестоимость есть меньше чем на 90% выручки контрагента.</li>
            <li><strong>Прибыль</strong> = выручка × маржа − маркетинг (потраченный за период). <strong>Рентабельность</strong> = прибыль / выручка.</li>
            <li><strong>ROI факт</strong> = (прирост тонн к {year - 1} × маржа на кг − потраченный маркетинг) / маркетинг. Больше нуля — прирост окупил затраты.</li>
            <li><strong>ROI план {year}</strong> = (плановый прирост за год × маржа на кг − весь бюджет года: план + факт) / бюджет. Показывает, окупит ли заложенный план маркетинговые затраты.</li>
          </ul>
        </details>
      </section>

      <Quality q={d.quality} noBase={noBase} year={year} />

      <section className="card flush">
        <h2>Ждут подтверждения</h2>
        {waiting.length === 0 ? <Empty>Все заказы обработаны.</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Заказ</th><th>Контрагент</th><th>Статус</th><th className="num">Сумма</th></tr></thead>
            <tbody>
              {waiting.map((o) => (
                <tr key={o.number}>
                  <td><Link href={`/manager/orders/${o.number}`}>{o.number}</Link><div className="small muted">{fmtDateTime(o.created_at)}</div></td>
                  <td>{o.counterparty}{o.approval_reason && <div className="small" style={{ color: 'var(--warn)' }}>{o.approval_reason}</div>}</td>
                  <td><OrderBadge status={o.status} /></td>
                  <td className="num">{fmtMoney(String(o.total), o.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>

      {errors.length > 0 && (
        <section className="card flush">
          <h2>Ошибки 1С по заказам</h2>
          <div className="table-wrap"><table className="data"><tbody>
            {errors.map((o) => (
              <tr key={o.number}>
                <td><Link href={`/manager/orders/${o.number}`}>{o.number}</Link><div className="small muted">{o.counterparty}</div></td>
                <td><span className="badge bad">{o.exchange_error_code}</span> <span className="small">{o.exchange_error_message}</span></td>
              </tr>
            ))}
          </tbody></table></div>
        </section>
      )}
    </div>
  );
}

function Quality({ q, noBase, year }: { q: { no_weight: number; no_cost: number; no_rate: number; from_history: boolean; history_base_rows: number; hist_no_amount: number }; noBase: boolean; year: number }) {
  const items: React.ReactNode[] = [];
  if (noBase) items.push(<>Нет продаж за {year - 1} год — план нулевой. <Link href="/manager/history">Загрузите историю продаж</Link>.</>);
  if (q.no_cost) items.push(<>В продажах {q.no_cost} товаров без себестоимости — <Link href="/manager/costs">загрузите файл себестоимости</Link>.</>);
  if (q.no_weight) items.push(<>{q.no_weight} проданных товаров без веса нетто в 1С — их продажи не попадают в тонны.</>);
  if (q.hist_no_amount) items.push(<>В загруженной истории за {year} год без сумм: {q.hist_no_amount} строк «контрагент × месяц» — выручка и прибыль за эти месяцы не посчитаны. <Link href="/manager/history">Загрузите историю с колонкой «Сумма»</Link>.</>);
  if (q.no_rate) items.push(<>Строк реализаций без курса валюты из 1С: {q.no_rate} — их выручка не учтена.</>);
  if (items.length === 0) return null;
  return (
    <div className="alert warn">
      <strong>Что уточнить в данных</strong>
      <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>{items.map((x, i) => <li key={i}>{x}</li>)}</ul>
    </div>
  );
}
