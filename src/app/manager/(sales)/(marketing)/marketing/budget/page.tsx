import Link from 'next/link';
import { budgetSave } from '@/app/actions/modules';
import { Empty, Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { kzt, num, pct } from '@/lib/fmt';
import { fmtDate, todayKz } from '@/lib/money';
import { budgetRows } from '@/lib/portal/budget';

const useTone = (u: number | null) => (u === null ? 'bad' : u > 1 ? 'bad' : u >= 0.5 ? 'ok' : 'warn');

/**
 * Маркетинг → Бюджет от оборота: каждому клиенту начисляется бюджет как % выручки без НДС с начала года,
 * рядом — сколько освоено (факт затрат) и запланировано. Видно, кто перерасходует и у кого бюджет простаивает.
 */
export default async function BudgetPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const today = todayKz();
  const year = Number(sp.y) >= 2020 && Number(sp.y) <= 2100 ? Number(sp.y) : Number(today.slice(0, 4));
  const { rows: all, globalPct, migrated, factTo } = await budgetRows(db(), user.tenant_id, year);
  const rows = all.filter((r) => r.revenue > 0 || r.fact > 0 || r.plan > 0).sort((a, b) => b.accrued - a.accrued);
  const t = rows.reduce((s, r) => ({ rev: s.rev + r.revenue, acc: s.acc + r.accrued, fact: s.fact + r.fact, plan: s.plan + r.plan }), { rev: 0, acc: 0, fact: 0, plan: 0 });
  const over = rows.filter((r) => r.fact > r.accrued && r.fact > 0);
  const idle = rows.filter((r) => r.accrued > 0 && r.fact === 0 && r.plan === 0);
  const back = `/manager/marketing/budget?y=${year}`;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Маркетинговый бюджет от оборота, {year}</h1>
          <p className="muted" style={{ margin: 0 }}>
            Клиенту начисляется бюджет = % × выручка без НДС с 1 января по {fmtDate(factTo)}. Освоено — затраты со статусом «факт», запланировано — «план» до конца года
            (из «Маркетинговые затраты»). Так маркетинг становится инвестицией с понятным лимитом, а не разовыми просьбами.
          </p>
        </div>
        <div className="row">
          <Link className="btn small" href={`/manager/marketing/budget?y=${year - 1}`}>← {year - 1}</Link>
          {year < Number(today.slice(0, 4)) && <Link className="btn small" href={`/manager/marketing/budget?y=${year + 1}`}>{year + 1} →</Link>}
        </div>
      </div>
      <Flash ok={sp.ok} error={sp.err} />

      <section className="card">
        <h2>Общий процент</h2>
        {migrated ? (
          <form action={budgetSave} className="row">
            <input type="hidden" name="back" value={back} />
            <label className="field" style={{ gridAutoFlow: 'column', alignItems: 'center', gap: 8 }}>
              <span>Бюджет, % оборота</span>
              <input name="pct" inputMode="decimal" defaultValue={num(globalPct, globalPct % 1 ? 2 : 0)} style={{ width: 80 }} />
            </label>
            <button className="btn">Сохранить</button>
            <span className="small muted">Клиенту можно задать свой процент в таблице ниже.</span>
          </form>
        ) : <p style={{ margin: 0 }}>Сейчас считается по 3%. Чтобы менять процент, выполните миграцию <b>db/migrations/0018_prototype_modules.sql</b> в Supabase SQL Editor.</p>}
      </section>

      <div className="tiles">
        <div className="tile"><div className="label">Начислено</div><div className="value">{kzt(t.acc)}</div><div className="hint">от выручки {kzt(t.rev)} без НДС</div></div>
        <div className="tile">
          <div className="label">Освоено</div><div className="value">{kzt(t.fact)}</div>
          <div className="hint"><span className={`badge ${useTone(t.acc ? t.fact / t.acc : null)}`}>{pct(t.acc ? t.fact / t.acc : null)}</span> от начисленного</div>
        </div>
        <div className="tile"><div className="label">Запланировано</div><div className="value">{kzt(t.plan)}</div><div className="hint">план затрат до конца года</div></div>
        <div className="tile"><div className="label">Внимание</div><div className="value">{over.length} / {idle.length}</div><div className="hint">перерасход / бюджет не используется</div></div>
      </div>

      <section className="card flush">
        <h2>По клиентам</h2>
        {rows.length ? (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr><th>Клиент</th><th className="num">Выручка без НДС</th><th className="num">%</th><th className="num">Начислено</th><th className="num">Освоено</th><th className="num">Освоение</th><th className="num">Осталось</th><th className="num">В плане</th><th className="num">Ориентир на год</th></tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td><Link href={`/manager/marketing?y=${year}&cp=${r.id}`}>{r.name}</Link><div className="small muted">{r.owner_name ?? ''}</div></td>
                    <td className="num">{kzt(r.revenue)}</td>
                    <td className="num">
                      {migrated ? (
                        <form action={budgetSave} className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
                          <input type="hidden" name="back" value={back} />
                          <input type="hidden" name="counterparty_id" value={r.id} />
                          <input name="pct" inputMode="decimal" defaultValue={r.own_pct ?? ''} placeholder={num(globalPct, globalPct % 1 ? 2 : 0)} style={{ width: 56 }} aria-label={`Процент для ${r.name}`} />
                          <button className="btn small" title="Пусто — общий процент">OK</button>
                        </form>
                      ) : num(r.pct, 1)}
                    </td>
                    <td className="num">{kzt(r.accrued)}</td>
                    <td className="num">{kzt(r.fact)}</td>
                    <td className="num"><span className={`badge ${useTone(r.use)}`}>{r.use === null ? 'без оборота' : pct(r.use)}</span></td>
                    <td className="num">{r.left < 0 ? <span className="tone-bad">−{kzt(-r.left)}</span> : kzt(r.left)}</td>
                    <td className="num">{kzt(r.plan)}</td>
                    <td className="num">{kzt(r.year_budget)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty>Нет выручки и затрат за {year} год.</Empty>}
      </section>
      <p className="small muted">Ориентир на год — % × выручка прошлого года × (1 + прирост плана из «Данные и план»). Освоение: зелёный — 50–100%, жёлтый — меньше половины, красный — перерасход.</p>
    </div>
  );
}
