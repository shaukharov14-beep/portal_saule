import Link from 'next/link';
import { scoringWeightsSave } from '@/app/actions/candidates';
import { CategoryBadge } from '@/components/Scoring';
import { Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { CATEGORIES, CRITERIA, getWeights } from '@/lib/portal/scoring';

/** Лист «Настройка весов и шкалы»: веса критериев и нормативы на 100 баллов. */
export default async function ScoringSettings({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const w = await getWeights(db(), user.tenant_id);
  const sum = CRITERIA.reduce((s, c) => s + w[c.key].weight, 0);

  return (
    <div className="stack">
      <div className="row"><Link href="/manager/sales/candidates" className="small">← Подбор дистрибьюторов</Link></div>
      <div className="page-head">
        <div>
          <h1>Веса и шкала оценки</h1>
          <p className="muted" style={{ margin: 0 }}>Веса критериев в процентах (сумма — 100%) и целевые нормативы: значение, при котором критерий даёт полный вес. Баллы кандидатов и клиентов пересчитываются сразу.</p>
        </div>
      </div>
      <Flash ok={sp.ok} error={sp.err} />

      <form action={scoringWeightsSave} className="card flush">
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>№</th><th>Критерий</th><th className="num">Вес, %</th><th className="num">Норматив на 100 баллов</th><th>Логика расчёта</th></tr></thead>
            <tbody>
              {CRITERIA.map((c, i) => (
                <tr key={c.key}>
                  <td>{i + 1}</td>
                  <td>{c.label}</td>
                  <td className="num"><input name={`w_${c.key}`} defaultValue={w[c.key].weight} inputMode="decimal" style={{ width: 80, textAlign: 'right' }} aria-label={`Вес: ${c.label}`} required /></td>
                  <td className="num">{c.target === null ? <span className="muted">по выбору</span>
                    : <><input name={`t_${c.key}`} defaultValue={w[c.key].target ?? ''} inputMode="numeric" style={{ width: 90, textAlign: 'right' }} aria-label={`Норматив: ${c.label}`} required /> <span className="small muted">{c.unit}</span></>}</td>
                  <td className="small muted">{c.logic}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr><td /><td>Итого сумма весов</td><td className="num">{sum.toLocaleString('ru-RU')}%</td><td colSpan={2} /></tr></tfoot>
          </table>
        </div>
        <div className="row" style={{ padding: 16 }}>
          <button className="btn primary">Сохранить</button>
          <button className="btn" name="reset" value="1">Вернуть веса из шаблона</button>
        </div>
      </form>

      <section className="card">
        <h2>Шкала итогового рейтинга</h2>
        <table className="data"><tbody>
          {CATEGORIES.map((c, i) => (
            <tr key={c.cat}>
              <td style={{ width: 160 }}>{i === 0 ? '80–100 баллов' : i === CATEGORIES.length - 1 ? 'менее 40 баллов' : `${c.min}–${CATEGORIES[i - 1].min - 1} баллов`}</td>
              <td><CategoryBadge cat={c.cat} /> {c.label} — {c.hint}</td>
            </tr>
          ))}
        </tbody></table>
        <p className="small muted" style={{ marginBottom: 0 }}>Ранг в городе: 1 + число дистрибьюторов того же города с баллом выше; при равном балле место общее.</p>
      </section>
    </div>
  );
}
