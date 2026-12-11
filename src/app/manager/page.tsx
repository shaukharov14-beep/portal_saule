import Link from 'next/link';
import { managerConfirm, managerRetry } from '@/app/actions/manager';
import { AutoSubmitSelect } from '@/components/AutoSubmit';
import { ConfirmButton } from '@/components/ConfirmButton';
import { SalesChart } from '@/components/SalesChart';
import { Empty, Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { kzt, MONTHS_FULL, num, pct, pctSigned, tone, tons } from '@/lib/fmt';
import { EXCHANGE_ERROR } from '@/lib/labels';
import { fmtDate, fmtDateTime, fmtMoney, todayKz } from '@/lib/money';
import { dashboardData, monthToDate, pipeline } from '@/lib/portal/analytics';

const STAGES: Record<string, string> = {
  submitted: 'Ждут подтверждения менеджера',
  needs_approval: 'На согласовании (лимит, просрочка)',
  confirmed: 'Подтверждены, ждут счёт из 1С',
  invoiced: 'Счёт выставлен, ждут отгрузки',
  unpaid: 'Отгружены, ждут оплаты',
};

/** Ниже этой доли выручки с себестоимостью маржа — оценка, ниже половины — не показывается. */
const COST_OK = 0.9;
const COST_MIN = 0.5;

export default async function ManagerHome({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const today = todayKz();
  const curYear = Number(today.slice(0, 4));
  const curMonth = Number(today.slice(5, 7));
  const curDay = Number(today.slice(8, 10));
  const year = Number(sp.y) >= 2020 && Number(sp.y) <= curYear ? Number(sp.y) : curYear;
  const maxMonth = year === curYear ? curMonth : 12;
  const through = Number(sp.m) >= 1 && Number(sp.m) <= maxMonth ? Number(sp.m) : maxMonth;
  const isDefault = year === curYear && through === maxMonth;
  // Текущий месяц ещё идёт: план и база прошлого года — пропорционально прошедшим дням.
  const daysInCur = new Date(Date.UTC(curYear, curMonth, 0)).getUTCDate();
  const partial = year === curYear && through === curMonth ? curDay / daysInCur : 1;

  const [d, stages, mtd] = await Promise.all([
    dashboardData(sql, user.tenant_id, year, through, partial),
    pipeline(sql, user.tenant_id),
    monthToDate(sql, user.tenant_id, today.slice(0, 8) + '01'),
  ]);
  const [waiting, errors, overdue, steps, [last]] = await Promise.all([
    sql`select o.number, o.status, o.total, o.currency, o.created_at, o.approval_reason, cp.id as cp_id, cp.name as counterparty
        from orders o join counterparties cp on cp.id = o.counterparty_id
        where o.tenant_id = ${user.tenant_id} and o.status in ('submitted','needs_approval')
        order by o.created_at limit 50`,
    sql`select o.number, o.exchange_error_code, o.exchange_error_message, cp.id as cp_id, cp.name as counterparty
        from orders o join counterparties cp on cp.id = o.counterparty_id
        where o.tenant_id = ${user.tenant_id} and o.status = 'confirmed' and o.exchange_error_code is not null
        order by o.updated_at desc limit 20`,
    sql`select cp.id as cp_id, cp.name as counterparty, b.currency, sum(b.overdue) as overdue
        from balances b join contracts c on c.id = b.contract_id join counterparties cp on cp.id = c.counterparty_id
        where b.tenant_id = ${user.tenant_id} and b.overdue > 0
        group by cp.id, cp.name, b.currency order by cp.name`,
    sql`select a.counterparty_id as cp_id, cp.name as counterparty, a.next_action, a.next_action_date
        from crm_accounts a join counterparties cp on cp.id = a.counterparty_id
        where a.tenant_id = ${user.tenant_id} and a.next_action_date <= ${today}::date and a.stage <> 'pause'
        order by a.next_action_date, cp.name limit 20`,
    sql`select max(created_at) as at from exchange_log where tenant_id = ${user.tenant_id}`,
  ]);
  const staleMin = last.at ? Math.round((Date.now() - new Date(last.at).getTime()) / 60_000) : null;
  const stale = staleMin === null || staleMin > 15;

  const t = d.totals;
  const periodLabel = (m: number) => (m === 1 ? 'январь' : `январь–${MONTHS_FULL[m - 1]}`);
  const period = `${periodLabel(through)} ${year}${partial < 1 ? ` (по ${curDay} ${MONTHS_GEN[curMonth - 1]})` : ''}`;
  const inWork = stages.filter((s) => ['confirmed', 'invoiced'].includes(s.stage)).reduce((s, x) => s + x.kg, 0);
  const monthPlan = d.months[curMonth - 1]?.plan ?? 0;
  const forecast = mtd + inWork;
  const g = d.settings.plan_growth_pct;
  const noBase = t.base_year_kg === 0;
  const cov = t.cost_coverage;
  const marginState: 'ok' | 'approx' | 'none' = t.margin_pct === null || cov === null || cov < COST_MIN ? 'none' : cov < COST_OK ? 'approx' : 'ok';
  const approx = marginState === 'approx' ? '≈ ' : '';
  const todo = waiting.length + errors.length + overdue.length + steps.length + (stale ? 1 : 0);

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Дашборд</h1>
          <p className="muted page-sub">
            Данные на {fmtDate(today)} · обмен с 1С: {last.at ? fmtDateTime(last.at) : 'ещё не было'}
          </p>
        </div>
      </div>

      <Flash ok={sp.ok} error={sp.err} />

      <section className="card flush decide" aria-labelledby="decide-h">
        <h2 id="decide-h">Требует решения{todo > 0 && <span className="count">{todo}</span>}</h2>
        {todo === 0 ? <Empty>Всё обработано: заказов на подтверждение, ошибок 1С и просрочек нет.</Empty> : (
          <div className="decide-groups">
            {waiting.length > 0 && (
              <div className="decide-group">
                <h3>Заказы ждут подтверждения</h3>
                <div className="table-wrap"><table className="data">
                  <thead><tr><th>Заказ</th><th>Контрагент</th><th className="num">Сумма</th><th><span className="sr-only">Действия</span></th></tr></thead>
                  <tbody>
                    {waiting.map((o) => (
                      <tr key={o.number}>
                        <td className="nowrap"><Link href={`/manager/orders/${o.number}`}>{o.number}</Link><div className="small muted">{fmtDateTime(o.created_at)}</div></td>
                        <td>{o.counterparty}
                          {o.status === 'needs_approval'
                            ? <div className="small tone-warn">На согласовании{o.approval_reason ? `: ${o.approval_reason}` : ''}</div>
                            : <div className="small muted">Ждёт подтверждения</div>}
                        </td>
                        <td className="num">{fmtMoney(String(o.total), o.currency)}</td>
                        <td className="actions">
                          <form action={managerConfirm}>
                            <input type="hidden" name="number" value={o.number} />
                            <input type="hidden" name="back" value="/manager" />
                            <ConfirmButton className="btn small primary" confirmLabel={o.status === 'needs_approval' ? 'Согласовать и подтвердить' : 'Подтвердить'}
                              title={`Подтвердить заказ ${o.number}?`}
                              message={<>{o.counterparty}, {fmtMoney(String(o.total), o.currency)}.{o.approval_reason ? ` Причина согласования: ${o.approval_reason}.` : ''} 1С создаст счёт при следующем обмене.</>}>
                              Подтвердить
                            </ConfirmButton>
                          </form>
                          <Link href={`/manager/orders/${o.number}`} className="btn small">Открыть</Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table></div>
              </div>
            )}

            {(errors.length > 0 || stale) && (
              <div className="decide-group">
                <h3>Обмен с 1С</h3>
                {stale && (
                  <p className="decide-line tone-bad">
                    {staleMin === null ? 'Обмена с 1С ещё не было.' : `Нет связи с 1С ${staleMin < 120 ? `${staleMin} мин` : `с ${fmtDateTime(last.at)}`}.`}
                    {' '}<span className="muted">Норма — каждые 2 минуты. Проверьте регламентное задание в 1С. <Link href="/manager/exchange">Журнал обмена</Link></span>
                  </p>
                )}
                {errors.length > 0 && (
                  <div className="table-wrap"><table className="data">
                    <thead><tr><th>Заказ</th><th>Ошибка</th><th><span className="sr-only">Действия</span></th></tr></thead>
                    <tbody>
                      {errors.map((o) => {
                        const e = EXCHANGE_ERROR[o.exchange_error_code];
                        return (
                          <tr key={o.number}>
                            <td className="nowrap"><Link href={`/manager/orders/${o.number}`}>{o.number}</Link><div className="small muted">{o.counterparty}</div></td>
                            <td>
                              <span className="badge bad" title={o.exchange_error_code}>{e?.label ?? 'Ошибка 1С'}</span>
                              {o.exchange_error_message && <div className="small">{o.exchange_error_message}</div>}
                              <div className="small muted">{e?.hint ?? 'Исправьте причину в 1С или на портале, затем повторите.'}</div>
                            </td>
                            <td className="actions">
                              <form action={managerRetry}>
                                <input type="hidden" name="number" value={o.number} />
                                <input type="hidden" name="back" value="/manager" />
                                <button className="btn small">Повторить</button>
                              </form>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table></div>
                )}
              </div>
            )}

            {overdue.length > 0 && (
              <div className="decide-group">
                <h3>Просрочка оплаты</h3>
                <div className="table-wrap"><table className="data">
                  <thead><tr><th>Контрагент</th><th className="num">Просрочено</th></tr></thead>
                  <tbody>
                    {overdue.map((r) => (
                      <tr key={`${r.cp_id}-${r.currency}`}>
                        <td><Link href={`/manager/sales/client/${r.cp_id}`}>{r.counterparty}</Link></td>
                        <td className="num tone-bad">{fmtMoney(String(r.overdue), r.currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table></div>
              </div>
            )}

            {steps.length > 0 && (
              <div className="decide-group">
                <h3>Шаги по клиентам на сегодня и просроченные</h3>
                <div className="table-wrap"><table className="data">
                  <thead><tr><th>Клиент</th><th>Шаг</th><th>Срок</th></tr></thead>
                  <tbody>
                    {steps.map((r) => {
                      const late = fmtIso(r.next_action_date) < today;
                      return (
                        <tr key={r.cp_id}>
                          <td><Link href={`/manager/sales/client/${r.cp_id}`}>{r.counterparty}</Link></td>
                          <td>{r.next_action ?? '—'}</td>
                          <td className="nowrap">{late ? <span className="badge bad">просрочен {fmtDate(r.next_action_date)}</span> : <span className="badge warn">сегодня</span>}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table></div>
              </div>
            )}
          </div>
        )}
      </section>

      <section className="stack results" aria-labelledby="results-h">
        <div className="section-head">
          <div>
            <h2 id="results-h">Итоги за {period}</h2>
            <p className="small muted">
              План — факт того же периода {year - 1} года +<Link href="/manager/history">{num(g, g % 1 ? 1 : 0)}%</Link>.{' '}
              <a href="#how">Как считается</a>
            </p>
          </div>
          <form className="row period">
            <label className="sr-only" htmlFor="f-y">Год</label>
            <AutoSubmitSelect id="f-y" name="y" defaultValue={String(year)}>
              {[curYear, curYear - 1, curYear - 2].map((y) => <option key={y} value={y}>{y}</option>)}
            </AutoSubmitSelect>
            <label className="sr-only" htmlFor="f-m">Период</label>
            <AutoSubmitSelect id="f-m" name="m" defaultValue={String(through)}>
              {MONTHS_FULL.slice(0, maxMonth).map((m, i) => <option key={m} value={i + 1}>{periodLabel(i + 1)}</option>)}
            </AutoSubmitSelect>
            <noscript><button className="btn small">Показать</button></noscript>
            {!isDefault && <Link href="/manager" className="btn small">Текущий год</Link>}
          </form>
        </div>

        {t.kg > 0 && (
          <p className="lead">
            Отгружено <strong>{tons(t.kg)}</strong>
            {t.plan_pct !== null && <> — <strong className={tone(t.plan_pct, 0.95, 0.8)}>{pct(t.plan_pct)}</strong> плана</>}
            {t.yoy !== null && <> и <strong>{pctSigned(t.yoy)}</strong> к {year - 1} году</>}.
            {marginState === 'ok' && t.profitability !== null && <> Рентабельность продаж после маркетинга — <strong>{pct(t.profitability, 1)}</strong>.</>}
            {marginState === 'ok' && t.roi_fact !== null && <> Маркетинг {t.roi_fact >= 0 ? 'окупился' : 'не окупился'}: ROI <strong>{pctSigned(t.roi_fact)}</strong>.</>}
            {marginState !== 'ok' && <> Прибыль и ROI пока <Link href="/manager/costs">не посчитать точно</Link>: себестоимость загружена на {pct(cov)} выручки.</>}
          </p>
        )}

        <div className="tiles kpi">
          <div className="tile">
            <div className="label">Отгрузки (sell-in)</div>
            <div className="value">{tons(t.kg)}</div>
            <div className="hint">план {tons(t.plan_kg)}{t.plan_pct !== null && <> · <strong className={tone(t.plan_pct, 0.95, 0.8)}>{pct(t.plan_pct)}</strong></>} · к {year - 1}: {pctSigned(t.yoy)}</div>
          </div>
          <div className="tile">
            <div className="label">Выручка без НДС</div>
            <div className="value">{kzt(t.revenue)}</div>
            <div className="hint">{t.kg_with_rev > 0 ? `${num(t.revenue / t.kg_with_rev)} ₸/кг` : '—'}{d.quality.hist_no_amount > 0 && ' · неполная: в истории нет сумм'}</div>
          </div>
          <div className={`tile ${marginState !== 'ok' ? 'warn' : ''}`}>
            <div className="label">Прибыль после маркетинга</div>
            {marginState === 'none'
              ? <><div className="value">—</div><div className="hint">себестоимость есть на {pct(cov)} выручки — <Link href="/manager/costs">загрузите файл</Link></div></>
              : <>
                  <div className="value">{approx}{kzt(t.profit)}</div>
                  <div className="hint">
                    рентабельность {approx}{pct(t.profitability, 1)} · маржа {approx}{pct(t.margin_pct, 1)} · маркетинг {kzt(t.mkt_fact)}
                    {marginState === 'approx' && <><br />оценка: себестоимость есть на {pct(cov)} выручки</>}
                  </div>
                </>}
          </div>
          <div className={`tile ${marginState !== 'ok' ? 'warn' : ''}`}>
            <div className="label">ROI маркетинга</div>
            <div className={`value ${marginState === 'ok' ? tone(t.roi_fact, 0.3, 0) : ''}`}>{marginState === 'none' ? '—' : `${approx}${pctSigned(t.roi_fact)}`}</div>
            <div className="hint">прирост к {year - 1} × маржа на кг − затраты, к затратам · план на год: {marginState === 'none' ? '—' : `${approx}${pctSigned(t.roi_plan)}`} · <Link href="/manager/marketing">журнал</Link></div>
          </div>
        </div>

        <Quality q={d.quality} noBase={noBase} year={year} />
      </section>

      <section className="card flush" aria-labelledby="work-h">
        <h2 id="work-h">Заказы в работе</h2>
        {year === curYear && (
          <p className={`work-forecast ${monthPlan > 0 && forecast < monthPlan * 0.8 ? 'tone-warn' : ''}`}>
            Прогноз на {MONTHS_FULL[curMonth - 1]}: <strong>{tons(forecast)}</strong>
            <span className="muted"> = отгружено {tons(mtd)} + в работе {tons(inWork)}{monthPlan > 0 && <> · план месяца {tons(monthPlan)} ({pct(forecast / monthPlan)})</>}</span>
          </p>
        )}
        <div className="table-wrap"><table className="data">
          <thead><tr><th>Стадия заказа</th><th className="num">Заказов</th><th className="num">Тонн</th><th className="num">Сумма</th></tr></thead>
          <tbody>
            {stages.map((s) => (
              <tr key={s.stage} className={s.orders ? undefined : 'is-empty'}>
                <td>{STAGES[s.stage]}</td>
                <td className="num">{s.orders}</td>
                <td className="num">{s.orders ? num(s.kg / 1000, 1) : '—'}</td>
                <td className="num">{s.orders ? kzt(s.amount_kzt) : '—'}{s.no_rate > 0 && <span className="badge warn" title="Нет курса валюты из 1С"> без курса: {s.no_rate}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      </section>

      <section className="card" aria-labelledby="chart-h">
        <h2 id="chart-h">Отгрузки по месяцам, т</h2>
        {d.months.every((x) => !x.fact && !x.base) ? <Empty>Продаж за {year} и {year - 1} пока нет: они появятся с реализациями из 1С или после загрузки <Link href="/manager/history">истории продаж</Link>.</Empty>
          : <SalesChart months={d.months} year={year} partialMonth={partial < 1 ? curMonth : undefined} />}
      </section>

      <section className="card flush" aria-labelledby="cp-h">
        <h2 id="cp-h">Контрагенты: план, прибыль и возврат на маркетинг</h2>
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
              {d.rows.map((r) => {
                // Те же пороги, что у итогов: < 50% себестоимости — не показываем, < 90% — оценка.
                const none = r.revenue > 0 && (r.cost_coverage === null || r.cost_coverage < COST_MIN);
                const rough = !none && r.cost_coverage !== null && r.cost_coverage < COST_OK && r.revenue > 0;
                const a = rough ? '≈ ' : '';
                const v = <T,>(x: T | null, f: (y: T) => string) => (none || x === null ? '—' : `${a}${f(x)}`);
                return (
                  <tr key={r.id}>
                    <td><Link href={`/manager/sales/client/${r.id}`}>{r.name}</Link>{r.base_year_kg === 0 && <div className="small muted">нет продаж в {year - 1} — плана нет</div>}</td>
                    <td className="num">{num(r.plan_kg / 1000, 1)}</td>
                    <td className="num">{num(r.kg / 1000, 1)}</td>
                    <td className={`num ${tone(r.plan_pct, 0.95, 0.8)}`}>{pct(r.plan_pct)}</td>
                    <td className="num">{r.base_kg ? `${r.growth_kg >= 0 ? '+' : '−'}${num(Math.abs(r.growth_kg) / 1000, 1)} т` : '—'}</td>
                    <td className="num">{kzt(r.revenue)}</td>
                    <td className="num hide-sm">{v(r.margin_pct, (x) => pct(x, 1))}</td>
                    <td className="num">{r.mkt_fact ? kzt(r.mkt_fact) : '—'}{r.mkt_year > r.mkt_fact + 1 && <div className="small muted">год: {kzt(r.mkt_year)}</div>}</td>
                    <td className={`num ${!rough && !none && r.profit !== null && r.profit < 0 ? 'tone-bad' : ''}`}>{v(r.profit, kzt)}</td>
                    <td className="num">{v(r.profitability, (x) => pct(x, 1))}</td>
                    <td className="num">{v(r.roi_fact, pctSigned)}</td>
                    <td className="num hide-sm">{v(r.roi_plan, pctSigned)}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <td>Итого</td>
                <td className="num">{num(t.plan_kg / 1000, 1)}</td><td className="num">{num(t.kg / 1000, 1)}</td>
                <td className="num">{pct(t.plan_pct)}</td>
                <td className="num">{t.base_kg ? `${t.kg >= t.base_kg ? '+' : '−'}${num(Math.abs(t.kg - t.base_kg) / 1000, 1)} т` : '—'}</td>
                <td className="num">{kzt(t.revenue)}</td><td className="num hide-sm">{marginState === 'none' ? '—' : `${approx}${pct(t.margin_pct, 1)}`}</td>
                <td className="num">{kzt(t.mkt_fact)}</td><td className="num">{marginState === 'none' ? '—' : `${approx}${kzt(t.profit)}`}</td>
                <td className="num">{marginState === 'none' ? '—' : `${approx}${pct(t.profitability, 1)}`}</td>
                <td className="num">{marginState === 'none' ? '—' : `${approx}${pctSigned(t.roi_fact)}`}</td>
                <td className="num hide-sm">{marginState === 'none' ? '—' : `${approx}${pctSigned(t.roi_plan)}`}</td>
              </tr>
            </tfoot>
          </table></div>
        )}
        <p className="table-legend small muted">
          Цветом отмечены только решения: % плана (зелёный — от 95%, янтарный — 80–94%, красный — ниже 80%) и убыток.
          «≈» — себестоимость загружена меньше чем на 90% выручки контрагента, прибыль и ROI оценочные; «—» — меньше чем на 50%, считать рано.
        </p>
        <details id="how" className="small muted how">
          <summary>Как считается</summary>
          <ul>
            <li><strong>План</strong> — факт контрагента за те же месяцы {year - 1} года +{num(g, g % 1 ? 1 : 0)}%. Для текущего месяца — пропорционально прошедшим дням. Новый контрагент без продаж в прошлом году плана не имеет.</li>
            <li><strong>Выручка</strong> — реализации из 1С в тенге без НДС (валюта — по курсу на дату реализации); за месяцы из загруженной истории — сумма из файла.</li>
            <li><strong>Маржа</strong> = (выручка − себестоимость) / выручка по реализациям, где у товаров есть себестоимость.</li>
            <li><strong>Прибыль</strong> = выручка × маржа − маркетинг (потраченный за период). <strong>Рентабельность</strong> = прибыль / выручка.</li>
            <li><strong>ROI факт</strong> = (прирост тонн к {year - 1} × маржа на кг − потраченный маркетинг) / маркетинг. Больше нуля — прирост окупил затраты.</li>
            <li><strong>ROI план {year}</strong> = (плановый прирост за год × маржа на кг − весь бюджет года: план + факт) / бюджет. Показывает, окупит ли заложенный план маркетинговые затраты.</li>
          </ul>
        </details>
      </section>
    </div>
  );
}

const MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const fmtIso = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10);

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
      <ul>{items.map((x, i) => <li key={i}>{x}</li>)}</ul>
    </div>
  );
}
