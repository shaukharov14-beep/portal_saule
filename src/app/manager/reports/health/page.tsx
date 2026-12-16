import Link from 'next/link';
import { healthNextStep } from '@/app/actions/modules';
import { StageBadge } from '@/components/Sales';
import { Empty, Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { pctSigned, tons } from '@/lib/fmt';
import { fmtMoneyRound } from '@/lib/money';
import { flatSignals, GRADE_LABEL, GRADE_TONE, HEALTH_WEIGHTS, healthRows, type HealthRow } from '@/lib/portal/health';

const card = (id: string) => `/manager/sales/client/${id}`;

function Score({ r }: { r: HealthRow }) {
  if (r.score === null) return <span className="badge" title="меньше двух составляющих с данными">—</span>;
  return <span className={`badge ${GRADE_TONE[r.grade]}`} title={GRADE_LABEL[r.grade]}>{r.score}</span>;
}

/** Отчёты → Здоровье клиентов: индекс 0–100 по каждому дистрибьютору и ранние сигналы с предлагаемым действием. */
export default async function HealthPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const all = await healthRows(db(), user.tenant_id);
  const only = sp.owner ?? '';
  const owners = [...new Set(all.map((r) => r.owner_name).filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b, 'ru'));
  const rows = only ? all.filter((r) => (r.owner_name ?? '') === only) : all;
  const sorted = [...rows].sort((a, b) => (a.score ?? 101) - (b.score ?? 101) || a.name.localeCompare(b.name, 'ru'));
  const signals = flatSignals(rows);
  const count = (g: HealthRow['grade']) => rows.filter((r) => r.grade === g).length;
  const noMsl = !all.some((r) => r.msl?.total);
  const back = `/manager/reports/health${only ? `?owner=${encodeURIComponent(only)}` : ''}`;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Здоровье клиентов</h1>
          <p className="muted" style={{ margin: 0 }}>
            Индекс 0–100 за последние 90 дней: динамика объёма {HEALTH_WEIGHTS.dynamics}%, ритм закупок {HEALTH_WEIGHTS.rhythm}%,
            обязательный ассортимент {HEALTH_WEIGHTS.msl}%, широта ассортимента {HEALTH_WEIGHTS.breadth}%, платёжная дисциплина {HEALTH_WEIGHTS.debt}%,
            запас у клиента {HEALTH_WEIGHTS.stock}%. Если для составляющей нет данных, её вес делится между остальными.
          </p>
        </div>
        {owners.length > 0 && (
          <form className="row" method="get">
            <label className="field" style={{ gridAutoFlow: 'column', alignItems: 'center', gap: 8 }}>
              <span>Менеджер</span>
              <select name="owner" defaultValue={only}>
                <option value="">все</option>
                {owners.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            </label>
            <button className="btn">Показать</button>
          </form>
        )}
      </div>
      <Flash ok={sp.ok} error={sp.err} />

      <div className="tiles">
        <div className="tile"><div className="label">Риск</div><div className="value">{count('risk')}</div><div className="hint">индекс ниже 45</div></div>
        <div className="tile"><div className="label">Внимание</div><div className="value">{count('watch')}</div><div className="hint">45–69</div></div>
        <div className="tile"><div className="label">Здоровы</div><div className="value">{count('good')}</div><div className="hint">70 и выше</div></div>
        <div className="tile"><div className="label">Сигналов</div><div className="value">{signals.filter((s) => s.tone !== 'info').length}</div><div className="hint">требуют действия</div></div>
      </div>

      <section className="card flush">
        <h2>Ранние сигналы</h2>
        <p className="small muted" style={{ padding: '0 20px', margin: '-6px 0 8px' }}>
          Сначала самые срочные. «В следующий шаг» записывает действие в CRM-карточку клиента со сроком через 2 дня.
        </p>
        {signals.length ? (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Клиент</th><th>Сигнал</th><th>Что сделать</th><th>Менеджер</th><th></th></tr></thead>
              <tbody>
                {signals.slice(0, 60).map((s) => (
                  <tr key={`${s.row.id}-${s.code}`}>
                    <td><Link href={card(s.row.id)}>{s.row.name}</Link></td>
                    <td><span className={`badge ${s.tone}`}>{s.text}</span></td>
                    <td className="small">{s.action}</td>
                    <td className="small muted">{s.row.owner_name ?? '—'}</td>
                    <td>
                      {s.row.next_action === s.action ? <span className="small muted">в плане</span> : (
                        <form action={healthNextStep}>
                          <input type="hidden" name="counterparty_id" value={s.row.id} />
                          <input type="hidden" name="action" value={s.action} />
                          <input type="hidden" name="back" value={back} />
                          <button className="btn small">В следующий шаг</button>
                        </form>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty>Сигналов нет.</Empty>}
      </section>

      <section className="card flush">
        <h2>Индекс по клиентам</h2>
        {sorted.length ? (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Клиент</th><th className="num">Индекс</th><th className="num">90 дней</th><th className="num">Динамика</th>
                  <th className="num">SKU</th><th className="num">MSL</th><th className="num">Дней с закупки</th><th className="num">Запас, дн.</th>
                  <th className="num">Просрочка</th><th>Из чего индекс</th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link href={card(r.id)}>{r.name}</Link>
                      <div className="small muted">{[r.channel, r.owner_name].filter(Boolean).join(' · ')} {r.stage !== 'active' && <StageBadge stage={r.stage} />}</div>
                    </td>
                    <td className="num"><Score r={r} /></td>
                    <td className="num">{tons(r.kg90)}</td>
                    <td className="num">{pctSigned(r.dynamics)}</td>
                    <td className="num">{r.skus90}{r.skusPrev ? <span className="small muted"> / {r.skusPrev}</span> : null}</td>
                    <td className="num">{r.msl?.total ? `${r.msl.have}/${r.msl.total}` : '—'}</td>
                    <td className="num">{r.daysSince ?? '—'}{r.medianGap ? <span className="small muted"> / {Math.round(r.medianGap)}</span> : null}</td>
                    <td className="num">{r.stockDays ?? '—'}</td>
                    <td className="num">{r.overdue && Number(r.overdue) > 0 ? fmtMoneyRound(r.overdue, r.currency) : '—'}</td>
                    <td className="small">
                      <details>
                        <summary>{r.signals.length ? `${r.signals.length} сигн.` : 'подробнее'}</summary>
                        <ul style={{ margin: '6px 0 0', paddingLeft: 16 }}>
                          {r.parts.map((p) => (
                            <li key={p.key}>
                              {p.label}: {p.score === null ? <span className="muted">нет данных</span> : <b>{Math.round(p.score * 100)}</b>} <span className="muted">— {p.text}</span>
                            </li>
                          ))}
                        </ul>
                      </details>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty>Нет действующих клиентов с продажами.</Empty>}
      </section>

      <p className="small muted">
        Данные: продажи по дням и отчёты о реализации 1С, накладные, сальдо 1С и отчёты об остатках клиентов («Подобрать заказ» в кабинете клиента).
        Дни с закупки — к обычному интервалу между закупками за год. Возвраты отдельно не учитываются: продажи уже за вычетом возвратов.
        {noMsl && <> Обязательный ассортимент пока не задан — <Link href="/manager/products/msl">задать список</Link>.</>}
      </p>
    </div>
  );
}
