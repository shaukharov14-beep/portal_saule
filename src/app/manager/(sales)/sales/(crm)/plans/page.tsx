import Link from 'next/link';
import { crmPlansSave } from '@/app/actions/crm';
import { PlanBar, PlanPct, fmtTons } from '@/components/Plans';
import { MonthPicker, StageBadge } from '@/components/Sales';
import { Empty, Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtInt, fmtMoneyRound, toCents } from '@/lib/money';
import { addMonths, currentMonth, isIdleStage, monthLabel, parseMonth } from '@/lib/portal/crm';
import { kpiOf, monthElapsed, planRows, ratio, sellinPlanOf, type PlanRow } from '@/lib/portal/plans';

/** CRM → План и KPI: дистрибьютору на месяц ставится план закупки у фабрики (sell-in), развития клиентской базы (АКБ) и вторичных продаж (sell-out). */
export default async function CrmPlans({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const month = parseMonth(sp.m) ?? currentMonth();
  const { rows: all, growthPct } = await planRows(db(), user.tenant_id, month);
  const rows = [...all].sort((a, b) => Number(isIdleStage(a.stage)) - Number(isIdleStage(b.stage)) || a.name.localeCompare(b.name, 'ru'));
  const expected = monthElapsed(month);

  const siPlan = rows.reduce((s, r) => s + (sellinPlanOf(r) ?? 0), 0);
  const siFact = rows.reduce((s, r) => s + r.sellin_fact, 0);
  // АКБ и sell-out — по тенговым дистрибьюторам с планом: суммировать точки и деньги в разных валютах нельзя.
  const kzt = rows.filter((r) => r.currency === 'KZT');
  const withAkb = kzt.filter((r) => r.akb_plan !== null);
  const akbPlan = withAkb.reduce((s, r) => s + (r.akb_plan ?? 0), 0);
  const akbFact = withAkb.reduce((s, r) => s + (r.akb_fact ?? 0), 0);
  const withSo = kzt.filter((r) => r.sellout_plan !== null);
  const soPlan = withSo.reduce((s, r) => s + toCents(r.sellout_plan), 0n);
  const soFact = withSo.reduce((s, r) => s + toCents(r.sellout_fact), 0n);
  const kpis = rows.map(kpiOf).filter((x): x is number => x !== null);
  const onTrack = kpis.filter((x) => x >= expected).length;
  const m7 = month.slice(0, 7);

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>План и KPI</h1>
          <p className="muted" style={{ margin: 0 }}>
            Дистрибьютору на {monthLabel(month)} ставятся три цели: закупка у фабрики (sell-in), развитие клиентской базы (АКБ — активные торговые точки) и объём вторичных продаж (sell-out).
            {expected > 0 && expected < 1 && ` Месяц прошёл на ${Math.round(expected * 100)}% — цвет процента сравнивает факт с этой долей плана.`}
          </p>
        </div>
        <MonthPicker month={month} />
      </div>
      <Flash ok={sp.ok} error={sp.err} />

      <div className="tiles">
        <div className="tile">
          <div className="label">Sell-in, т</div>
          <div className="value">{fmtTons(siFact)} <span className="small muted">из {fmtTons(siPlan)}</span></div>
          <div className="hint"><PlanPct value={ratio(siFact, siPlan)} expected={expected} /> закупка у фабрики, все клиенты</div>
          <PlanBar value={ratio(siFact, siPlan)} expected={expected} />
        </div>
        <div className="tile">
          <div className="label">АКБ, точек (₸)</div>
          <div className="value">{withAkb.length ? <>{fmtInt(akbFact)} <span className="small muted">из {fmtInt(akbPlan)}</span></> : <span className="muted">нет плана</span>}</div>
          <div className="hint"><PlanPct value={ratio(akbFact, akbPlan)} expected={expected} /> по {withAkb.length} дистрибьюторам с планом</div>
          <PlanBar value={ratio(akbFact, akbPlan)} expected={expected} />
        </div>
        <div className="tile">
          <div className="label">Sell-out (₸)</div>
          <div className="value">{withSo.length ? fmtMoneyRound(soFact, 'KZT') : <span className="muted">нет плана</span>}</div>
          <div className="hint"><PlanPct value={ratio(soFact, soPlan)} expected={expected} /> из {soPlan ? fmtMoneyRound(soPlan, 'KZT') : '—'}, вторичные продажи</div>
          <PlanBar value={ratio(soFact, soPlan)} expected={expected} />
        </div>
        <div className={`tile ${kpis.length && onTrack < kpis.length ? 'warn' : ''}`}>
          <div className="label">Идут по плану</div>
          <div className="value">{onTrack} <span className="small muted">из {kpis.length}</span></div>
          <div className="hint">сводный KPI не ниже ожидаемого к сегодняшнему дню</div>
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="card"><Empty>Клиентов пока нет — план ставится клиенту после подписания договора.</Empty></div>
      ) : (
        <>
        {/* Отдельная форма: Enter в поле плана сохраняет, а не копирует. */}
        <form id="plans-copy" action={crmPlansSave} hidden>
          <input type="hidden" name="month" value={month} />
          <input type="hidden" name="copy" value="1" />
        </form>
        <form action={crmPlansSave} className="card flush">
          <input type="hidden" name="month" value={month} />
          <div className="row" style={{ padding: '12px 16px', justifyContent: 'space-between' }}>
            <span className="small muted">Sell-in — в тоннах; пустое поле — план по правилу «тот же месяц прошлого года +{growthPct.toLocaleString('ru-RU')}%» (серым). Sell-out — в валюте договора.</span>
            <span className="row">
              <button className="btn primary">Сохранить планы</button>
              <button className="btn" form="plans-copy" title="Только тем, у кого на этот месяц плана ещё нет">Скопировать из {monthLabel(addMonths(month, -1), true)}</button>
            </span>
          </div>
          <div className="table-wrap"><table className="data">
            <thead>
              <tr>
                <th rowSpan={2}>Дистрибьютор</th>
                <th colSpan={3} className="num">Sell-in, т</th>
                <th colSpan={3} className="num">АКБ, точек</th>
                <th colSpan={3} className="num">Sell-out</th>
                <th rowSpan={2} className="num" title="Среднее выполнение по показателям с планом">KPI</th>
              </tr>
              <tr>
                <th className="num">План</th><th className="num">Факт</th><th className="num">%</th>
                <th className="num">План</th><th className="num">Факт</th><th className="num">%</th>
                <th className="num">План</th><th className="num">Факт</th><th className="num">%</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => <PlanLine key={r.id} r={r} expected={expected} m7={m7} />)}
            </tbody>
          </table></div>
          <div className="row" style={{ padding: 16 }}><button className="btn primary">Сохранить планы</button></div>
        </form>
        </>
      )}
      <p className="small muted" style={{ margin: 0 }}>
        Факт sell-in — отгрузки 1С (или загруженная история продаж за месяц), в килограммах по весу товара. АКБ и sell-out — из загруженного дистрибьютором sell-out, пока его нет — из показателей территории в карточке клиента.
        Сводный KPI — среднее выполнение по тем показателям, где есть план (каждый учитывается не больше 150%). Процент роста для sell-in — <Link href="/manager/reports/data">Отчёты → Данные и план</Link>.
      </p>
    </div>
  );
}

const inputStyle = { width: 90, textAlign: 'right' as const };

function PlanLine({ r, expected, m7 }: { r: PlanRow; expected: number; m7: string }) {
  const siPlan = sellinPlanOf(r);
  const soPct = r.sellout_plan === null ? null : ratio(toCents(r.sellout_fact), toCents(r.sellout_plan));
  return (
    <tr>
      <td>
        <input type="hidden" name="id" value={r.id} />
        <Link href={`/manager/sales/client/${r.id}?m=${m7}`}><strong>{r.name}</strong></Link>
        <div className="small muted row" style={{ gap: 6 }}>
          <StageBadge stage={r.stage} />
          {[r.territory, r.currency !== 'KZT' && r.currency, r.owner_name].filter(Boolean).join(' · ')}
        </div>
      </td>
      <td className="num">
        <input name={`si_${r.id}`} inputMode="decimal" style={inputStyle} aria-label={`План sell-in, т: ${r.name}`}
          defaultValue={r.sellin_plan !== null ? String(r.sellin_plan / 1000).replace('.', ',') : ''}
          placeholder={r.sellin_auto !== null ? fmtTons(r.sellin_auto) : ''} />
      </td>
      <td className="num">{fmtTons(r.sellin_fact)}</td>
      <td className="num"><PlanPct value={ratio(r.sellin_fact, siPlan)} expected={expected} /></td>
      <td className="num">
        <input name={`akb_${r.id}`} inputMode="numeric" style={inputStyle} aria-label={`План АКБ: ${r.name}`} defaultValue={r.akb_plan ?? ''} />
      </td>
      <td className="num">{fmtInt(r.akb_fact)}</td>
      <td className="num"><PlanPct value={ratio(r.akb_fact, r.akb_plan)} expected={expected} /></td>
      <td className="num">
        <input name={`so_${r.id}`} inputMode="decimal" style={{ ...inputStyle, width: 120 }} aria-label={`План sell-out, ${r.currency}: ${r.name}`}
          defaultValue={r.sellout_plan !== null ? String(Number(r.sellout_plan)).replace('.', ',') : ''} />
        {r.currency !== 'KZT' && <div className="small muted">{r.currency}</div>}
      </td>
      <td className="num">{r.sellout_fact !== null ? fmtMoneyRound(r.sellout_fact, r.currency) : '—'}</td>
      <td className="num"><PlanPct value={soPct} expected={expected} /></td>
      <td className="num"><PlanPct value={kpiOf(r)} expected={expected} /></td>
    </tr>
  );
}
