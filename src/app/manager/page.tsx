import Link from 'next/link';
import { managerConfirm, managerRetry } from '@/app/actions/manager';
import { AutoSubmitSelect } from '@/components/AutoSubmit';
import { BarList } from '@/components/BarList';
import { ConfirmButton } from '@/components/ConfirmButton';
import { SalesChart } from '@/components/SalesChart';
import { Empty, Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { kzt, MONTHS_FULL, num, pct, pctSigned, tone, tons } from '@/lib/fmt';
import { EXCHANGE_ERROR } from '@/lib/labels';
import { fmtDate, fmtDateTime, fmtMoney, plusDays, todayKz } from '@/lib/money';
import { coverageData, dashboardData, EXPENSE_KINDS, monthToDate, pipeline, selloutData } from '@/lib/portal/analytics';

// Раскладка — как в прототипе «Дашборд 2.0» (артефакт на данных «ПП КФС 2026»):
// итог одной фразой → 6 показателей → сейчас в работе → sell-in план/факт → клиенты и рентабельность
// → sell-in и sell-out → маркетинговые мероприятия → покрытие территории.

const STAGES: Record<string, string> = {
  submitted: 'Ждут подтверждения',
  needs_approval: 'На согласовании',
  confirmed: 'Ждут счёт из 1С',
  invoiced: 'Ждут отгрузки',
  unpaid: 'Отгружены, ждут оплаты',
};

/** Ниже этой доли выручки с себестоимостью маржа — оценка, ниже половины — не показывается. */
const COST_OK = 0.9;
const COST_MIN = 0.5;
/** Цель покрытия территории: доля активных точек (АКБ) от всех точек (ОКБ). */
const COVERAGE_GOAL = 0.4;
/** Запас у дистрибьютора: больше — риск просрочки и возвратов, меньше — пустых полок. */
const STOCK_MAX_WEEKS = 6;
const STOCK_MIN_WEEKS = 2;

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
  const periodStart = `${year}-01-01`;
  const lastMonthStart = `${year}-${String(through).padStart(2, '0')}-01`;
  const periodEnd = through === 12 ? `${year + 1}-01-01` : `${year}-${String(through + 1).padStart(2, '0')}-01`;

  const [d, stages, mtd, cov] = await Promise.all([
    dashboardData(sql, user.tenant_id, year, through, partial),
    pipeline(sql, user.tenant_id),
    monthToDate(sql, user.tenant_id, today.slice(0, 8) + '01'),
    coverageData(sql, user.tenant_id, lastMonthStart),
  ]);
  const so = await selloutData(sql, user.tenant_id, periodStart, periodEnd, d.sellinKg);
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
        where a.tenant_id = ${user.tenant_id} and a.next_action_date <= ${today}::date and a.stage not in ('pause', 'inactive', 'declined') and not cp.deleted
        order by a.next_action_date, cp.name limit 20`,
    sql`select max(created_at) as at from exchange_log where tenant_id = ${user.tenant_id}`,
  ]);
  const staleMin = last.at ? Math.round((Date.now() - new Date(last.at).getTime()) / 60_000) : null;
  // Пока 1С не обращается к порталу (обмена не было 30 дней), счета и отгрузки вносятся вручную: вместо «нет связи» —
  // заказы, которые ждут ручного ввода в 1С.
  const manualMode = staleMin === null || staleMin > 30 * 24 * 60;
  const stale = !manualMode && staleMin > 15;
  const [manual] = manualMode
    ? await sql`select count(*) filter (where status = 'confirmed' and invoice_guid_1c is null)::int as to_invoice,
                       count(*) filter (where status = 'invoiced')::int as to_ship
                from orders where tenant_id = ${user.tenant_id}`
    : [{ to_invoice: 0, to_ship: 0 }];
  const manualTodo = manual.to_invoice + manual.to_ship;
  // Подписанные договоры, которым портал не подобрал тип цен сам: каталог клиента закрыт, пока менеджер не назначит.
  const noPrice = await sql`
    select d.number, cp.name as counterparty from contract_drafts d join counterparties cp on cp.id = d.counterparty_id
    where d.tenant_id = ${user.tenant_id} and d.status = 'signed' and d.channel_id is null and d.terms <> '{}'::jsonb
      and not exists (select 1 from contracts c where c.counterparty_id = d.counterparty_id and c.active)
    order by d.factory_signed_at`;

  const t = d.totals;
  const periodLabel = (m: number) => (m === 1 ? 'январь' : `январь–${MONTHS_FULL[m - 1]}`);
  const period = `${periodLabel(through)} ${year}${partial < 1 ? ` (по ${curDay} ${MONTHS_GEN[curMonth - 1]})` : ''}`;
  const lastName = `${MONTHS_FULL[through - 1]}${partial < 1 ? ` (по ${curDay}-е)` : ''}`;
  const inWork = stages.filter((s) => ['confirmed', 'invoiced'].includes(s.stage)).reduce((s, x) => s + x.kg, 0);
  const monthPlan = d.months[curMonth - 1]?.plan ?? 0;
  const forecast = mtd + inWork;
  const g = d.settings.plan_growth_pct;
  const noBase = t.base_year_kg === 0;
  const costCov = t.cost_coverage;
  const marginState: 'ok' | 'approx' | 'none' = t.margin_pct === null || costCov === null || costCov < COST_MIN ? 'none' : costCov < COST_OK ? 'approx' : 'ok';
  const approx = marginState === 'approx' ? '≈ ' : '';
  const todo = noPrice.length + waiting.length + errors.length + overdue.length + steps.length + (stale ? 1 : 0) + (manualTodo ? 1 : 0);

  // Последний месяц периода.
  const lm = d.months[through - 1];
  const lmPlan = lm.plan * partial;
  const lmPct = lmPlan > 0 ? lm.fact / lmPlan : null;
  const lmKgRev = d.rows.reduce((s, r) => s + (r.last_rev > 0 ? r.last_kg : 0), 0);

  // Покрытие и запас.
  const okb = cov.rows.reduce((s, r) => s + r.okb, 0);
  const akb = cov.rows.reduce((s, r) => s + r.akb, 0);
  const covPct = okb > 0 ? akb / okb : null;
  const soKg = so.reduce((s, r) => s + r.sellout_kg, 0);
  const soIn = so.reduce((s, r) => s + r.sellin_kg, 0);
  const stockRows = so.filter((r) => r.weeks !== null);
  const stockKg = stockRows.reduce((s, r) => s + (r.stock_kg ?? 0), 0);
  const weeklyKg = stockRows.reduce((s, r) => s + (r.weeks ? (r.stock_kg ?? 0) / r.weeks : 0), 0);
  const stockWeeks = weeklyKg > 0 ? stockKg / weeklyKg : null;
  const weeksTone = (w: number | null) => (w === null ? '' : w > STOCK_MAX_WEEKS ? 'tone-bad' : w < STOCK_MIN_WEEKS ? 'tone-warn' : 'tone-ok');

  const top = d.rows.filter((r) => r.revenue > 0).slice(0, 12);
  const segName = { kz: 'Казахстан (договоры в тенге)', export: 'Экспорт (договоры в валюте)' } as const;
  const stageMax = Math.max(...stages.map((s) => s.kg));

  return (
    <div className="stack dash">
      <div className="page-head">
        <div>
          <h1>Дашборд</h1>
          <p className="muted page-sub">
            Данные на {fmtDate(today)} · обмен с 1С: {last.at ? fmtDateTime(last.at) : 'ещё не было'}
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

      <Flash ok={sp.ok} error={sp.err} />

      {todo > 0 && (
        <a href="#live" className="alert warn todo-link">
          <strong>Требует решения: {todo}</strong>
          <span>
            {[
              waiting.length && `заказов ждут подтверждения — ${waiting.length}`,
              errors.length && `ошибок 1С — ${errors.length}`,
              stale && 'нет связи с 1С',
              manualTodo && `внести в 1С вручную — ${manualTodo}`,
              overdue.length && `просрочка у ${overdue.length} ${plural(overdue.length, 'клиента', 'клиентов', 'клиентов')}`,
              steps.length && `шагов по клиентам — ${steps.length}`,
            ].filter(Boolean).join(' · ')}
          </span>
        </a>
      )}

      <header className="dash-head">
        {t.kg > 0 || t.plan_kg > 0 ? (
          <p className="lead">
            За {period} отгружено <strong>{tons(t.kg)}</strong>
            {t.plan_pct !== null && <> — <strong className={tone(t.plan_pct, 0.95, 0.8)}>{pct(t.plan_pct)}</strong> плана</>}
            {t.yoy !== null && <> и <strong>{pctSigned(t.yoy)}</strong> к тому же периоду {year - 1}</>}.
            {through > 1 && lmPct !== null && <> В {MONTHS_PREP[through - 1]} выполнено <strong className={tone(lmPct, 0.95, 0.8)}>{pct(lmPct)}</strong> месячного плана{partial < 1 ? ' (на сегодня)' : ''}.</>}
          </p>
        ) : <p className="lead muted">Продаж за {year} пока нет: они появятся с реализациями из 1С или после загрузки <Link href="/manager/reports/data">истории продаж</Link>.</p>}
        <p className="small muted">
          План — факт того же периода {year - 1} года +<Link href="/manager/reports/data">{num(g, g % 1 ? 1 : 0)}%</Link>. Выручка — с НДС, в тенге; маржа и рентабельность — без НДС. <a href="#how">Как считается</a>
        </p>
      </header>

      <section className="tiles tiles-6" aria-label="Ключевые показатели">
        <div className="tile">
          <div className="label">Sell-in, {periodLabel(through)}</div>
          <div className="value">{tons(t.kg)}</div>
          <div className="hint">план {tons(t.plan_kg)} · к {year - 1}: {pctSigned(t.yoy)}</div>
        </div>
        <div className="tile">
          <div className="label">Sell-in, {lastName}</div>
          <div className="value">{tons(lm.fact)}</div>
          <div className="hint">план {tons(lmPlan)} · выполнение <strong className={tone(lmPct, 0.95, 0.8)}>{pct(lmPct)}</strong></div>
        </div>
        <div className="tile">
          <div className="label">Выручка, {lastName}</div>
          <div className="value">{kzt(lm.revenue)}</div>
          <div className="hint">средняя цена {lmKgRev > 0 ? `${num(lm.revenue / lmKgRev)} ₸/кг` : '—'} · клиентов {lm.clients}</div>
        </div>
        <div className={`tile ${marginState !== 'ok' ? 'warn' : ''}`}>
          <div className="label">Рентабельность, {periodLabel(through)}</div>
          {marginState === 'none'
            ? <><div className="value">—</div><div className="hint">себестоимость есть на {pct(costCov)} выручки — <Link href="/manager/costs">загрузите файл</Link></div></>
            : <>
                <div className="value">{approx}{pct(t.margin_pct, 1)}</div>
                <div className="hint">валовая маржа · после маркетинга {approx}{pct(t.profitability, 1)} · ROI {approx}{pctSigned(t.roi_fact)}</div>
              </>}
        </div>
        <div className={`tile ${covPct === null ? 'muted-tile' : ''}`}>
          <div className="label">Покрытие АКБ / ОКБ</div>
          <div className={`value ${tone(covPct, COVERAGE_GOAL, COVERAGE_GOAL * 0.75)}`}>{pct(covPct)}</div>
          <div className="hint">{covPct === null
            ? <>нет данных — <Link href="/manager/sales">внесите АКБ и ОКБ</Link></>
            : <>цель {pct(COVERAGE_GOAL)} · активных ТТ {num(akb)} из {num(okb)}{cov.month && cov.month < lastMonthStart && <>, за {MONTHS_FULL[Number(cov.month.slice(5, 7)) - 1]}</>}</>}</div>
        </div>
        <div className="tile">
          <div className="label">Запас у дистрибьюторов</div>
          <div className={`value ${weeksTone(stockWeeks)}`}>{stockWeeks === null ? '—' : `${num(stockWeeks, 1)} нед.`}</div>
          <div className="hint">{so.length === 0 ? 'появится с загрузкой sell-out (этап 6)' : <>sell-out / sell-in: {pct(soIn > 0 ? soKg / soIn : null)}</>}</div>
        </div>
      </section>

      <Quality q={d.quality} noBase={noBase} year={year} />

      <section className="dash-sec" id="live" aria-labelledby="live-h">
        <div className="sec-head"><h2 id="live-h">Сейчас в работе</h2></div>
        <p className="sec-note">Заказы портала по стадиям прямо сейчас — сколько тонн уже «в трубе» до конца месяца. Обновляется с каждым обменом с 1С.</p>
        <div className="card">
          {year === curYear && (
            <p className={`work-forecast ${monthPlan > 0 && forecast < monthPlan * 0.8 ? 'tone-warn' : ''}`}>
              Прогноз на {MONTHS_FULL[curMonth - 1]}: <strong>{tons(forecast)}</strong>
              <span className="muted"> = отгружено {tons(mtd)} + в работе {tons(inWork)}{monthPlan > 0 && <> · план месяца {tons(monthPlan)} ({pct(forecast / monthPlan)})</>}</span>
            </p>
          )}
          {stages.every((s) => !s.orders) ? <Empty>Открытых заказов нет.</Empty> : (
            <BarList caption="Заказы по стадиям: тонны и сумма" max={stageMax}
              rows={stages.map((s) => ({
                key: s.stage, label: STAGES[s.stage], sub: s.orders ? `${s.orders} ${plural(s.orders, 'заказ', 'заказа', 'заказов')}` : 'нет',
                bars: [{ value: s.kg, tone: s.stage === 'needs_approval' ? 'soft' : 'fact' }],
                text: s.orders ? <>{tons(s.kg)}<div className="small muted">{kzt(s.amount_kzt)}{s.no_rate > 0 && ` · без курса: ${s.no_rate}`}</div></> : '—',
              }))} />
          )}
        </div>
        {todo > 0 && (
          <div className="card flush decide" aria-labelledby="decide-h">
            <h3 id="decide-h" className="card-h">Требует решения<span className="count">{todo}</span></h3>
<div className="decide-groups">
            {noPrice.length > 0 && (
              <div className="decide-group">
                <h3>Назначить тип цен</h3>
                {noPrice.map((d) => (
                  <p key={d.number} className="decide-line">
                    {d.counterparty}: договор {d.number} подписан, тип цен по условиям не подобран — каталог клиента закрыт.
                    {' '}<Link href={`/contract/${encodeURIComponent(d.number)}`}>Назначить</Link>
                  </p>
                ))}
              </div>
            )}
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
                              message={<>{o.counterparty}, {fmtMoney(String(o.total), o.currency)}.{o.approval_reason ? ` Причина согласования: ${o.approval_reason}.` : ''} 1С создаст счёт при следующем обмене.
                                <label className="field" style={{ marginTop: 12 }}>Дата готовности (увидит клиент)
                                  <input type="date" name="ready_date" required min={todayKz()} defaultValue={plusDays(todayKz(), 2)} />
                                </label></>}>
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

            {(errors.length > 0 || stale || manualTodo > 0) && (
              <div className="decide-group">
                <h3>Обмен с 1С</h3>
                {manualTodo > 0 && (
                  <p className="decide-line">
                    {[manual.to_invoice && `ждут счёта — ${manual.to_invoice}`, manual.to_ship && `ждут отгрузки — ${manual.to_ship}`].filter(Boolean).join(', ')}.
                    {' '}<span className="muted">1С пока не подключена: заказы вводятся в 1С вручную, счёт и накладная вносятся на портал.</span>
                    {' '}<Link href="/manager/manual">Ручной обмен</Link>
                  </p>
                )}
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
          </div>
        )}
      </section>

      <section className="dash-sec" id="sellin" aria-labelledby="sellin-h">
        <div className="sec-head"><h2 id="sellin-h">Sell-in: план и факт по месяцам, т</h2></div>
        <div className="card">
          {d.months.every((x) => !x.fact && !x.base) ? <Empty>Продаж за {year} и {year - 1} пока нет: они появятся с реализациями из 1С или после загрузки <Link href="/manager/reports/data">истории продаж</Link>.</Empty>
            : <SalesChart months={d.months} year={year} partialMonth={partial < 1 ? curMonth : undefined} />}
        </div>
        <div className="card flush">
          <h3 className="card-h">Выполнение плана, {periodLabel(through)}</h3>
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Разрез</th><th className="num">План, т</th><th className="num">Факт, т</th><th className="num">Выполнение</th></tr></thead>
            <tbody>
              {d.segments.map((s) => (
                <tr key={s.segment} className={s.kg || s.plan_kg ? undefined : 'is-empty'}>
                  <td>{segName[s.segment]}</td>
                  <td className="num">{num(s.plan_kg / 1000, 1)}</td>
                  <td className="num">{num(s.kg / 1000, 1)}</td>
                  <td className={`num ${tone(s.plan_pct, 0.95, 0.8)}`}>{pct(s.plan_pct)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr><td>Итого</td><td className="num">{num(t.plan_kg / 1000, 1)}</td><td className="num">{num(t.kg / 1000, 1)}</td><td className={`num ${tone(t.plan_pct, 0.95, 0.8)}`}>{pct(t.plan_pct)}</td></tr></tfoot>
          </table></div>
        </div>
      </section>

      <section className="dash-sec" id="clients" aria-labelledby="clients-h">
        <div className="sec-head"><h2 id="clients-h">Выручка и рентабельность по клиентам, {periodLabel(through)}</h2></div>
        <div className="grid2">
          <div className="card">
            <h3 className="card-h0">Топ-{top.length || 12} клиентов по выручке</h3>
            {top.length === 0 ? <Empty>Выручки за период нет.</Empty> : (
              <BarList caption="Выручка по клиентам" rows={top.map((r) => ({
                key: r.id, label: <Link href={`/manager/sales/client/${r.id}`}>{r.name}</Link>,
                bars: [{ value: r.revenue }],
                text: <>{kzt(r.revenue)}<div className="small muted">{tons(r.kg)}</div></>,
              }))} />
            )}
          </div>
          <div className="card">
            <h3 className="card-h0">Казахстан и экспорт: доля выручки и маржа</h3>
            {t.revenue <= 0 ? <Empty>Выручки за период нет.</Empty> : (
              <BarList caption="Доля выручки и валовая маржа по разрезам" max={1}
                legend={[{ tone: 'fact', label: 'Доля выручки' }, { tone: 'ink', label: 'Валовая маржа' }]}
                rows={d.segments.map((s) => ({
                  key: s.segment, label: segName[s.segment],
                  bars: [{ value: s.share ?? 0, tone: 'fact' }, { value: marginState === 'none' ? 0 : s.margin_pct ?? 0, tone: 'ink' }],
                  text: <>{pct(s.share)}<div className="small muted">маржа {marginState === 'none' ? '—' : `${approx}${pct(s.margin_pct, 1)}`}</div></>,
                }))} />
            )}
          </div>
        </div>
      <div className="card flush">
        <h3 className="card-h">Все контрагенты: план, прибыль и возврат на маркетинг</h3>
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
            <li><strong>Выручка</strong> — реализации из 1С в тенге с НДС (экспорт — без НДС, валюта — по курсу на дату реализации); за месяцы из загруженного отчёта 1С — сумма из отчёта.</li>
            <li><strong>Маржа</strong> = (выручка без НДС − себестоимость) / выручка без НДС по реализациям, где у товаров есть себестоимость.</li>
            <li><strong>Прибыль</strong> = выручка без НДС × маржа − маркетинг (потраченный за период). <strong>Рентабельность</strong> = прибыль / выручка без НДС.</li>
            <li><strong>ROI факт</strong> = (прирост тонн к {year - 1} × маржа на кг − потраченный маркетинг) / маркетинг. Больше нуля — прирост окупил затраты.</li>
            <li><strong>ROI план {year}</strong> = (плановый прирост за год × маржа на кг − весь бюджет года: план + факт) / бюджет. Показывает, окупит ли заложенный план маркетинговые затраты.</li>
          </ul>
        </details>
      </div>
      </section>

      <section className="dash-sec" id="sellout" aria-labelledby="sellout-h">
        <div className="sec-head"><h2 id="sellout-h">Sell-in и sell-out по дистрибьюторам, т</h2></div>
        <p className="sec-note">Sell-in — сколько отгрузили мы, sell-out — сколько дистрибьютор продал в точки. Если sell-out меньше sell-in, растёт склад у дистрибьютора, и следующий заказ будет меньше. Сравниваются одни и те же месяцы — те, за которые дистрибьютор загрузил отчёт.</p>
        {so.length === 0 ? (
          <div className="card"><Empty>Sell-out пока нет: его будут загружать сами дистрибьюторы в кабинете (этап 6). Тогда здесь появятся продажи в точки, остатки на складе и запас в неделях.</Empty></div>
        ) : (
          <div className="grid2">
            <div className="card">
              <BarList caption="Sell-in и sell-out по дистрибьюторам, т"
                legend={[{ tone: 'fact', label: 'Sell-in' }, { tone: 'ink', label: 'Sell-out' }]}
                rows={so.map((r) => ({
                  key: r.id, label: <Link href={`/manager/sales/client/${r.id}`}>{r.name}</Link>, sub: r.months,
                  bars: [{ value: r.sellin_kg / 1000, tone: 'fact' }, { value: r.sellout_kg / 1000, tone: 'ink' }],
                  text: <>{num(r.sellin_kg / 1000, 1)} / {num(r.sellout_kg / 1000, 1)}</>,
                }))} />
            </div>
            <div className="card flush">
              <div className="table-wrap"><table className="data">
                <thead><tr><th>Дистрибьютор</th><th className="num">Sell-out / in</th><th className="num">Остаток, т</th><th className="num">Запас, нед.</th></tr></thead>
                <tbody>
                  {so.map((r) => (
                    <tr key={r.id}>
                      <td>{r.name}</td>
                      <td className={`num ${r.ratio !== null && r.ratio < 0.85 ? 'tone-warn' : ''}`}>{pct(r.ratio)}</td>
                      <td className="num">{r.stock_kg === null ? '—' : num(r.stock_kg / 1000, 1)}</td>
                      <td className={`num ${weeksTone(r.weeks)}`}>{num(r.weeks, 1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
              <p className="table-legend small muted">Запас больше {STOCK_MAX_WEEKS} недель — красным: риск просрочки и возвратов; меньше {STOCK_MIN_WEEKS} — янтарным: риск пустых полок.</p>
            </div>
          </div>
        )}
      </section>

      <section className="dash-sec" id="marketing" aria-labelledby="mkt-h">
        <div className="sec-head"><h2 id="mkt-h">Рентабельность маркетинговых мероприятий</h2></div>
        <p className="sec-note">ROI = (доп. маржа − затраты) / затраты. Доп. маржа — прирост тонн клиента за дни мероприятия к тем же дням {year - 1} года × маржа на кг этого клиента. Скидки по соглашениям сюда не входят — они уже в цене.</p>
        <div className="card flush">
          {d.expenses.length === 0 ? <Empty>Мероприятий за период нет. <Link href="/manager/marketing">Журнал маркетинговых затрат</Link></Empty> : (
            <div className="table-wrap"><table className="data dense">
              <thead><tr>
                <th>Мероприятие</th><th>Клиент</th><th className="hide-sm">Вид</th>
                <th className="num">Затраты</th><th className="num">Доп. выручка</th><th className="num">Доп. маржа</th><th className="num">ROI</th>
              </tr></thead>
              <tbody>
                {d.expenses.map((e) => (
                  <tr key={e.id}>
                    <td>{e.title}<div className="small muted">{fmtDate(e.period_from)} – {fmtDate(e.period_to)}</div></td>
                    <td><Link href={`/manager/sales/client/${e.cp_id}`}>{e.client}</Link></td>
                    <td className="small muted hide-sm">{EXPENSE_KINDS[e.kind] ?? e.kind}</td>
                    <td className="num">{e.status === 'plan' ? <><span className="badge">план</span> {kzt(e.amount)}</> : kzt(e.spent)}
                      {e.status === 'fact' && e.spent + 1 < e.amount && <div className="small muted">из {kzt(e.amount)}</div>}</td>
                    <td className="num">{e.incr_rev === null ? '—' : kzt(e.incr_rev)}</td>
                    <td className="num">{e.incr_margin === null || marginState === 'none' ? '—' : `${approx}${kzt(e.incr_margin)}`}</td>
                    <td className={`num ${marginState === 'ok' && e.roi !== null ? (e.roi >= 0.5 ? 'tone-ok' : e.roi >= 0 ? 'tone-warn' : 'tone-bad') : ''}`}>
                      {e.status === 'plan' ? <span className="muted">после проведения</span> : e.roi === null || marginState === 'none' ? '—' : `${approx}${pctSigned(e.roi)}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
          <p className="table-legend small muted">
            ROI: зелёный — от +50%, янтарный — 0…+50%, красный — затраты не окупились. Если у клиента в те же дни несколько мероприятий, прирост засчитан каждому.{' '}
            <Link href="/manager/marketing">Журнал затрат</Link>
          </p>
        </div>
      </section>

      <section className="dash-sec" id="coverage" aria-labelledby="cov-h">
        <div className="sec-head"><h2 id="cov-h">Покрытие территории: АКБ / ОКБ{cov.month && <>, {MONTHS_FULL[Number(cov.month.slice(5, 7)) - 1]} {cov.month.slice(0, 4)}</>}</h2></div>
        <div className="card">
          {cov.rows.length === 0 ? <Empty>Показателей АКБ и ОКБ пока нет. Их вносят на карточке клиента в «<Link href="/manager/sales">Продажах</Link>», а с этапа 6 АКБ будет считаться из sell-out.</Empty> : (
            <BarList caption="Покрытие АКБ к ОКБ по территориям" max={1}
              legend={[{ tone: 'fact', label: 'Доля активных точек' }]}
              refLine={{ value: COVERAGE_GOAL, label: `Цель ${pct(COVERAGE_GOAL)}` }}
              rows={cov.rows.map((r) => {
                const p = r.okb > 0 ? r.akb / r.okb : 0;
                return {
                  key: r.territory, label: r.territory, sub: r.clients.length > 1 || r.clients[0] !== r.territory ? r.clients.join(', ') : undefined,
                  bars: [{ value: p, tone: p >= COVERAGE_GOAL ? 'fact' : p === 0 ? 'bad' : 'muted' }],
                  text: <>{pct(p)}<div className="small muted">{num(r.akb)} из {num(r.okb)} ТТ{p < COVERAGE_GOAL && r.okb > 0 ? ` · до цели ${num(Math.ceil(r.okb * COVERAGE_GOAL - r.akb))}` : ''}</div></>,
                };
              })} />
          )}
        </div>
      </section>
    </div>
  );
}

const MONTHS_PREP = ['январе', 'феврале', 'марте', 'апреле', 'мае', 'июне', 'июле', 'августе', 'сентябре', 'октябре', 'ноябре', 'декабре'];
const plural = (n: number, one: string, few: string, many: string) => {
  const a = n % 100, b = n % 10;
  return a > 10 && a < 20 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many;
};
const MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const fmtIso = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10);

function Quality({ q, noBase, year }: { q: { no_weight: number; no_cost: number; no_rate: number; from_history: boolean; history_base_rows: number; hist_no_amount: number }; noBase: boolean; year: number }) {
  const items: React.ReactNode[] = [];
  if (noBase) items.push(<>Нет продаж за {year - 1} год — план нулевой. <Link href="/manager/reports/data">Загрузите историю продаж</Link>.</>);
  if (q.no_cost) items.push(<>В продажах {q.no_cost} товаров без себестоимости — <Link href="/manager/costs">загрузите файл себестоимости</Link>.</>);
  if (q.no_weight) items.push(<>{q.no_weight} проданных товаров без веса нетто в 1С — их продажи не попадают в тонны.</>);
  if (q.hist_no_amount) items.push(<>В загруженной истории за {year} год без сумм: {q.hist_no_amount} строк «контрагент × месяц» — выручка и прибыль за эти месяцы не посчитаны. <Link href="/manager/reports/data">Загрузите историю с колонкой «Сумма»</Link>.</>);
  if (q.no_rate) items.push(<>Строк реализаций без курса валюты из 1С: {q.no_rate} — их выручка не учтена.</>);
  if (items.length === 0) return null;
  return (
    <div className="alert warn">
      <strong>Что уточнить в данных</strong>
      <ul>{items.map((x, i) => <li key={i}>{x}</li>)}</ul>
    </div>
  );
}
