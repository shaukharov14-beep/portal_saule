import { BUSINESS_SECTIONS, businessValue } from '@/lib/portal/profile';
import {
  CATEGORY_INFO, CRITERIA, totals, type Biz, type Category, type Score, type Weights,
} from '@/lib/portal/scoring';

/** Категория A/B/C/D: буква + подпись, цвет только вместе с текстом. */
export function CategoryBadge({ cat, full = false }: { cat: Category | null | undefined; full?: boolean }) {
  if (!cat) return <span className="muted">—</span>;
  const c = CATEGORY_INFO[cat];
  return <span className={`badge ${c.tone}`} title={`${c.label} — ${c.hint}`}>{full ? `${cat} — ${c.label}` : cat}</span>;
}

/** Поля анкеты «О бизнесе» для формы (клиент в профиле, менеджер в карточке кандидата). */
export function BusinessFields({ business, auto = true }: { business: Biz; auto?: boolean }) {
  const val = (k: string) => (business[k] === undefined || business[k] === null ? '' : String(business[k]));
  const t = totals(business);
  const autoBySection: Record<string, [string, number | null]> = {
    '2–4. Команды и торговые представители (ТП)': ['Всего ТП', t.reps],
    '7–8. Логистика и доставка': ['Всего машин', t.trucks],
    '9. Складские мощности': ['Общая площадь, м²', t.warehouse],
  };
  return (
    <>
      {BUSINESS_SECTIONS.map((s) => (
        <section key={s.title} className="card stack" style={{ gap: 12 }}>
          <h2 style={{ margin: 0 }}>{s.title}</h2>
          {s.note && <p className="small muted" style={{ margin: 0 }}>{s.note}</p>}
          <div className="form-grid">
            {s.fields.map((f) => (
              <label key={f.key} className="field" style={f.wide ? { gridColumn: '1 / -1' } : undefined}>
                {f.label}
                {f.type === 'area' ? <textarea name={f.key} defaultValue={val(f.key)} placeholder={f.hint} maxLength={2000} />
                  : f.type === 'choice' ? (
                    <select name={f.key} defaultValue={val(f.key)}>
                      {f.options!.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                  ) : <input name={f.key} defaultValue={val(f.key)} placeholder={f.hint} inputMode={f.type === 'int' ? 'numeric' : undefined} maxLength={300} />}
              </label>
            ))}
            {auto && autoBySection[s.title] && (
              <div className="field">
                {autoBySection[s.title][0]}
                <div className="auto-total num" title="Считается после сохранения">{autoBySection[s.title][1]?.toLocaleString('ru-RU') ?? '—'}</div>
              </div>
            )}
          </div>
        </section>
      ))}
    </>
  );
}

/** Ответы анкеты для просмотра (карточка контрагента у менеджера). */
export function BusinessView({ business }: { business: Biz }) {
  const t = totals(business);
  const extra: Record<string, [string, number | null]> = {
    '2–4. Команды и торговые представители (ТП)': ['Всего ТП', t.reps],
    '7–8. Логистика и доставка': ['Всего машин', t.trucks],
    '9. Складские мощности': ['Общая площадь, м²', t.warehouse],
  };
  return (
    <div className="grid-2">
      {BUSINESS_SECTIONS.map((s) => (
        <div key={s.title}>
          <div className="small muted" style={{ fontWeight: 600, marginBottom: 4 }}>{s.title}</div>
          <table className="data"><tbody>
            {s.fields.map((f) => (
              <tr key={f.key}><td className="muted small" style={{ width: '45%' }}>{f.label}</td>
                <td style={{ whiteSpace: 'pre-wrap' }}>{businessValue(f, business[f.key]) || <span className="muted">—</span>}</td></tr>
            ))}
            {extra[s.title] && (
              <tr><td className="muted small">{extra[s.title][0]}</td><td><strong>{extra[s.title][1]?.toLocaleString('ru-RU') ?? '—'}</strong></td></tr>
            )}
          </tbody></table>
        </div>
      ))}
    </div>
  );
}

/** Разбор балла по критериям: значение, доля норматива, баллы из веса. */
export function ScoreBreakdown({ score, weights, rank, rankOf }: { score: Score | null; weights: Weights; rank?: number | null; rankOf?: number }) {
  if (!score) return <p className="muted" style={{ margin: 0 }}>Анкета не заполнена — балл не считается. Заполните параметры 2–9.</p>;
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="row" style={{ gap: 12, alignItems: 'baseline' }}>
        <span className="score-big num">{score.total.toLocaleString('ru-RU', { minimumFractionDigits: 1 })}</span>
        <span className="muted">из 100</span>
        <CategoryBadge cat={score.category} full />
        {rank && <span className="muted small">ранг в городе: {rank}{rankOf ? ` из ${rankOf}` : ''}</span>}
      </div>
      <p className="small muted" style={{ margin: 0 }}>{CATEGORY_INFO[score.category].hint[0].toUpperCase() + CATEGORY_INFO[score.category].hint.slice(1)}.</p>
      <table className="data dense">
        <thead><tr><th>Критерий</th><th>Значение</th><th className="num">Вес</th><th style={{ width: '28%' }}>Выполнение</th><th className="num">Баллы</th></tr></thead>
        <tbody>
          {CRITERIA.map((c) => {
            const p = score.parts.find((x) => x.key === c.key)!;
            const w = weights[c.key];
            return (
              <tr key={c.key}>
                <td title={c.logic}>{c.label}{w.target !== null && <div className="small muted">норматив {w.target.toLocaleString('ru-RU')} {c.unit}</div>}</td>
                <td>{p.value}</td>
                <td className="num">{w.weight.toLocaleString('ru-RU')}%</td>
                <td><div className="meter" aria-label={`${Math.round(p.ratio * 100)}%`}><span style={{ width: `${Math.round(p.ratio * 100)}%` }} /></div></td>
                <td className="num">{p.points.toLocaleString('ru-RU', { minimumFractionDigits: 1 })}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot><tr><td colSpan={4}>Итоговый балл</td><td className="num">{score.total.toLocaleString('ru-RU', { minimumFractionDigits: 1 })}</td></tr></tfoot>
      </table>
    </div>
  );
}
