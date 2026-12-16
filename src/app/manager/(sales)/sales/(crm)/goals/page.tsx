import Link from 'next/link';
import { Fragment } from 'react';
import { goalSave } from '@/app/actions/modules';
import { PlanBar, PlanPct, fmtTons } from '@/components/Plans';
import { Empty, Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { num, pct } from '@/lib/fmt';
import { cascade, parseQuarter, quarterKey, quarterLabel } from '@/lib/portal/goals';
import { addMonths, monthLabel } from '@/lib/portal/crm';
import { ratio } from '@/lib/portal/plans';

/**
 * CRM → Цели квартала: каскад OKR → KPI. Цель компании (Objective) и измеримые результаты (Key Results) →
 * планы менеджеров → планы дистрибьюторов. Видно, какая часть цели не разложена на дистрибьюторов.
 */
export default async function GoalsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const quarter = parseQuarter(sp.q);
  const { goal, migrated, owners, total, elapsed, months } = await cascade(db(), user.tenant_id, quarter);
  const key = quarterKey(quarter);
  const prevQ = quarterKey(addMonths(quarter, -3));
  const nextQ = quarterKey(addMonths(quarter, 3));
  const goalKg = goal?.sellin_kg ?? null;
  const gap = goalKg !== null ? goalKg - total.plan : null;
  const back = `/manager/sales/goals?q=${key}`;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Цели квартала: {quarterLabel(quarter)}</h1>
          <p className="muted" style={{ margin: 0 }}>
            Каскад OKR → KPI: цель компании раскладывается на менеджеров, а у каждого менеджера — на его дистрибьюторов (планы на {months.map((m) => monthLabel(m, true)).join(', ')} из «План и KPI»).
            {elapsed > 0 && elapsed < 1 && ` Квартал прошёл на ${Math.round(elapsed * 100)}%.`}
          </p>
        </div>
        <div className="row">
          <Link className="btn small" href={`/manager/sales/goals?q=${prevQ}`}>← {prevQ}</Link>
          <Link className="btn small" href={`/manager/sales/goals?q=${nextQ}`}>{nextQ} →</Link>
        </div>
      </div>
      <Flash ok={sp.ok} error={sp.err} />

      <section className="card">
        <h2>Цель компании</h2>
        {!migrated ? (
          <p style={{ margin: 0 }}>Чтобы записать цель, выполните миграцию <b>db/migrations/0018_prototype_modules.sql</b> в Supabase SQL Editor. Каскад планов ниже уже работает.</p>
        ) : (
          <form action={goalSave} className="form-grid">
            <input type="hidden" name="quarter" value={key} />
            <input type="hidden" name="back" value={back} />
            <label className="field" style={{ gridColumn: '1 / -1' }}>Цель (Objective)
              <input name="title" defaultValue={goal?.title ?? ''} placeholder="Например: стать №1 по вафлям в Южном регионе" maxLength={300} required />
            </label>
            <label className="field">Sell-in за квартал, т
              <input name="sellin_t" inputMode="decimal" defaultValue={goalKg !== null ? num(goalKg / 1000, 1).replace(/\s/g, '') : ''} />
            </label>
            <label className="field">Обязательный ассортимент, % в среднем
              <input name="msl_pct" inputMode="decimal" defaultValue={goal?.msl_pct ?? ''} />
            </label>
            <label className="field">Активных клиентов
              <input name="active_clients" inputMode="numeric" defaultValue={goal?.active_clients ?? ''} />
            </label>
            <div><button className="btn primary">Сохранить цель</button></div>
          </form>
        )}
      </section>

      <div className="tiles">
        <div className="tile">
          <div className="label">Sell-in, т</div>
          <div className="value">{fmtTons(total.fact)} <span className="small muted">из {fmtTons(goalKg ?? total.plan)}</span></div>
          <div className="hint"><PlanPct value={ratio(total.fact, goalKg ?? total.plan)} expected={elapsed} /> {goalKg !== null ? 'к цели компании' : 'к сумме планов дистрибьюторов'}</div>
          <PlanBar value={ratio(total.fact, goalKg ?? total.plan)} expected={elapsed} />
        </div>
        <div className="tile">
          <div className="label">Разложено на дистрибьюторов</div>
          <div className="value">{fmtTons(total.plan)} <span className="small muted">т</span></div>
          <div className="hint">
            {gap === null ? 'цель в тоннах не задана' : gap > 0 ? <span className="badge warn">не разложено {fmtTons(gap)} т</span> : <span className="badge ok">цель покрыта планами</span>}
          </div>
        </div>
        <div className="tile">
          <div className="label">Обязательный ассортимент</div>
          <div className="value">{pct(total.msl)}</div>
          <div className="hint">{goal?.msl_pct != null ? `цель ${num(goal.msl_pct)}%` : 'в среднем по клиентам, 90 дней'}</div>
        </div>
        <div className="tile">
          <div className="label">Активных клиентов</div>
          <div className="value">{total.active}</div>
          <div className="hint">{goal?.active_clients != null ? `цель ${goal.active_clients}` : 'с закупкой в квартале'}</div>
        </div>
      </div>

      <section className="card flush">
        <h2>Менеджеры и их дистрибьюторы</h2>
        {owners.length ? (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Менеджер / дистрибьютор</th><th className="num">План, т</th><th className="num">Факт, т</th><th className="num">Выполнение</th><th className="num">Доля цели</th><th className="num">MSL</th></tr></thead>
              <tbody>
                {owners.map((o) => (
                  <Fragment key={o.owner}>
                    <tr style={{ background: 'var(--surface-2, rgba(0,0,0,.03))' }}>
                      <td><b>{o.owner}</b> <span className="small muted">· клиентов {o.clients.length}, активных {o.active}</span></td>
                      <td className="num"><b>{fmtTons(o.plan)}</b></td>
                      <td className="num"><b>{fmtTons(o.fact)}</b></td>
                      <td className="num"><PlanPct value={ratio(o.fact, o.plan)} expected={elapsed} /></td>
                      <td className="num">{goalKg ? pct(o.plan / goalKg) : '—'}</td>
                      <td className="num">{pct(o.msl)}</td>
                    </tr>
                    {o.clients.map((c) => (
                      <tr key={c.id}>
                        <td style={{ paddingLeft: 28 }}><Link href={`/manager/sales/client/${c.id}`}>{c.name}</Link></td>
                        <td className="num">{c.plan === null ? <span className="muted">нет плана</span> : fmtTons(c.plan)}</td>
                        <td className="num">{fmtTons(c.fact)}</td>
                        <td className="num"><PlanPct value={ratio(c.fact, c.plan)} expected={elapsed} /></td>
                        <td className="num"></td>
                        <td className="num">{pct(c.msl)}</td>
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty>Нет действующих клиентов.</Empty>}
      </section>
      <p className="small muted">Планы дистрибьюторов на месяц ставятся во вкладке «План и KPI»; без введённого плана — по правилу «тот же месяц прошлого года + прирост». MSL — доля обязательного ассортимента, закупленная за 90 дней.</p>
    </div>
  );
}
