import Link from 'next/link';
import { PlanBar, PlanPct, fmtTons } from '@/components/Plans';
import { Empty } from '@/components/ui';
import { kzt, num, pct } from '@/lib/fmt';
import { fmtDate } from '@/lib/money';
import { clientContext } from '@/lib/portal/context';
import { monthLabel } from '@/lib/portal/crm';
import { quarterLabel } from '@/lib/portal/goals';
import { partnerPlan } from '@/lib/portal/jbp';
import { COMMIT_UNIT } from '@/lib/portal/marketing';
import { ratio } from '@/lib/portal/plans';

const unitText = (v: number, unit: string, currency: string) =>
  unit === 'kg' ? `${fmtTons(v)} т` : unit === 'amount' ? `${num(v)} ${currency === 'KZT' ? '₸' : currency}` : `${num(v)} ${COMMIT_UNIT[unit] ?? ''}`;

/**
 * Кабинет партнёра → Наш план: совместный бизнес-план с фабрикой. План закупки на месяц и квартал, обязательства
 * по соглашениям и сколько осталось до скидки или бонуса, обязательный ассортимент, маркетинговый бюджет, запас.
 */
export default async function PartnerPlanPage() {
  const { user, sql, contract } = await clientContext();
  if (!contract) return null;
  const p = await partnerPlan(sql, user.tenant_id, user.counterparty_id);
  const monthLeft = p.monthPlan !== null ? Math.max(0, p.monthPlan - p.monthFact) : null;
  const qLeft = p.qPlan !== null ? Math.max(0, p.qPlan - p.qFact) : null;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Наш план</h1>
          <p className="muted" style={{ margin: 0 }}>
            Общий план с фабрикой «Сауле»: цели на {monthLabel(p.month)} и {quarterLabel(p.quarter)}, ваши обязательства и бонусы, обязательный ассортимент и маркетинговый бюджет.
            Эти же цифры видит ваш менеджер.
          </p>
        </div>
        <Link href="/catalog" className="btn primary">Сделать заказ</Link>
      </div>

      <div className="tiles">
        <div className="tile">
          <div className="label">Закупка за {monthLabel(p.month)}, т</div>
          <div className="value">{fmtTons(p.monthFact)} {p.monthPlan !== null && <span className="small muted">из {fmtTons(p.monthPlan)}</span>}</div>
          <div className="hint">
            {p.monthPlan === null ? 'план на месяц не задан' : <><PlanPct value={ratio(p.monthFact, p.monthPlan)} expected={p.monthElapsed} /> {monthLeft ? `до плана ${fmtTons(monthLeft)} т` : 'план выполнен'}</>}
          </div>
          <PlanBar value={ratio(p.monthFact, p.monthPlan)} expected={p.monthElapsed} />
        </div>
        <div className="tile">
          <div className="label">{quarterLabel(p.quarter)}, т</div>
          <div className="value">{fmtTons(p.qFact)} {p.qPlan !== null && <span className="small muted">из {fmtTons(p.qPlan)}</span>}</div>
          <div className="hint">
            {p.qPlan === null ? 'план на квартал не задан' : <><PlanPct value={ratio(p.qFact, p.qPlan)} expected={p.qElapsed} /> {qLeft ? `до плана ${fmtTons(qLeft)} т` : 'план выполнен'}</>}
          </div>
          <PlanBar value={ratio(p.qFact, p.qPlan)} expected={p.qElapsed} />
        </div>
        <div className="tile">
          <div className="label">Обязательный ассортимент</div>
          <div className="value">{p.msl?.total ? <>{p.msl.have} <span className="small muted">из {p.msl.total}</span></> : <span className="muted">—</span>}</div>
          <div className="hint">{p.msl?.total ? `SKU закуплено за 90 дней (${pct(p.msl.pct)})` : 'список ещё не согласован'}</div>
        </div>
        <div className="tile">
          <div className="label">Запас у вас</div>
          <div className="value">{p.stockDays === null ? <span className="muted">—</span> : <>{p.stockDays} <span className="small muted">дн.</span></>}</div>
          <div className="hint">{p.stockDate ? `по отчёту об остатках от ${fmtDate(p.stockDate)}` : <>внесите остатки в <Link href="/catalog">«Подобрать заказ»</Link></>}</div>
        </div>
      </div>

      <section className="card flush">
        <h2>Обязательства и бонусы</h2>
        {p.commitments.length ? (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Соглашение</th><th className="num">Обязательство</th><th className="num">Выполнено</th><th className="num">Осталось</th><th>Срок</th></tr></thead>
              <tbody>
                {p.commitments.map((c) => (
                  <tr key={c.number}>
                    <td><Link href={`/agreements/${encodeURIComponent(c.number)}`}>{c.title}</Link><div className="small muted">№ {c.number}{c.value_pct ? ` · скидка ${num(Number(c.value_pct), 2)}%` : ''}</div></td>
                    <td className="num">{unitText(c.target, c.unit, contract.currency)}</td>
                    <td className="num"><PlanPct value={c.pct} expected={c.timePct} /> <span className="small muted">{unitText(c.done, c.unit, contract.currency)}</span></td>
                    <td className="num">{c.done >= c.target ? <span className="badge ok">выполнено</span> : <b>{unitText(c.target - c.done, c.unit, contract.currency)}</b>}</td>
                    <td>до {fmtDate(c.valid_to)}<div className="small muted">по данным: {c.source}</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty>Действующих соглашений с обязательством по объёму нет. Предложить соглашение можно в разделе <Link href="/agreements">«Соглашения»</Link>.</Empty>}
      </section>

      <div className="grid2">
        <section className="card">
          <h2>Обязательный ассортимент</h2>
          {!p.msl?.total ? <p className="muted" style={{ margin: 0 }}>Список обязательных SKU фабрика ещё не задала.</p>
            : p.missing.length ? (
              <>
                <p className="small muted" style={{ marginTop: 0 }}>Не закупались 90 дней — их ждут в торговых точках:</p>
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {p.missing.map((m) => <li key={m.id}><Link href={`/catalog?q=${encodeURIComponent(m.name)}`}>{m.name}</Link></li>)}
                </ul>
              </>
            ) : <p style={{ margin: 0 }}><span className="badge ok">Все {p.msl.total} SKU в наличии</span></p>}
        </section>
        <section className="card">
          <h2>Маркетинговый бюджет {p.month.slice(0, 4)}</h2>
          {p.budget ? (
            <>
              <div className="row" style={{ justifyContent: 'space-between' }}><span>Начислено ({num(p.budget.pct, p.budget.pct % 1 ? 2 : 0)}% закупок без НДС)</span><b>{kzt(p.budget.accrued)}</b></div>
              <div className="row" style={{ justifyContent: 'space-between' }}><span>Использовано</span><b>{kzt(p.budget.fact)}</b></div>
              <div className="row" style={{ justifyContent: 'space-between' }}><span>Доступно</span><b>{kzt(Math.max(0, p.budget.left))}</b></div>
              <PlanBar value={p.budget.accrued > 0 ? p.budget.fact / p.budget.accrued : null} />
              <p className="small muted" style={{ marginBottom: 0 }}>
                Бюджет растёт вместе с закупками. Как его потратить (реклама, мотивация, акции, семплинг) — предложите в <Link href="/agreements">«Соглашениях»</Link>.
                {p.budgets.length > 0 && ` Действуют бюджетные соглашения: ${p.budgets.map((b) => b.title).join(', ')}.`}
              </p>
            </>
          ) : <p className="muted" style={{ margin: 0 }}>Нет данных о закупках в этом году.</p>}
        </section>
      </div>
    </div>
  );
}
