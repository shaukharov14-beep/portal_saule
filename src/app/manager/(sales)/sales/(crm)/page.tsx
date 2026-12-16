import Link from 'next/link';
import { SalesBoard, type BoardCard } from '@/components/SalesBoard';
import { Delta, MonthPicker, Signals, StageBadge } from '@/components/Sales';
import { Empty, Flash } from '@/components/ui';
import { CategoryBadge } from '@/components/Scoring';
import { getWeights, scoreOf, type Biz } from '@/lib/portal/scoring';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtDate, fmtInt, fmtMoneyRound, toCents, todayKz } from '@/lib/money';
import {
  addMonths, ALL_STAGES, defaultMonth, deltaPct, isCandidateStage, isIdleStage, isInactiveStage, monthLabel, needsAttention, parseMonth, salesRows, STAGE_HINT, STAGE_LABEL, STAGES,
  type SalesRow,
} from '@/lib/portal/crm';

const SORTS: Record<string, { label: string; cmp: (a: SalesRow, b: SalesRow) => number }> = {
  attention: { label: 'Сначала требующие действия', cmp: (a, b) => weight(b) - weight(a) || a.name.localeCompare(b.name, 'ru') },
  akb: { label: 'АКБ', cmp: (a, b) => (b.akb ?? -1) - (a.akb ?? -1) },
  avg: { label: 'Ср. продажа в точку', cmp: (a, b) => cmpBig(b.avg, a.avg) },
  growth: { label: 'Рост АКБ', cmp: (a, b) => (deltaPct(b.akb, b.akb_prev) ?? -1e9) - (deltaPct(a.akb, a.akb_prev) ?? -1e9) },
  shipped: { label: 'Отгрузки', cmp: (a, b) => cmpBig(toCents(b.shipped), toCents(a.shipped)) },
  next: { label: 'Следующее действие', cmp: (a, b) => (a.next_action_date ?? '9999').localeCompare(b.next_action_date ?? '9999') },
  name: { label: 'Название', cmp: (a, b) => a.name.localeCompare(b.name, 'ru') },
};

function weight(r: SalesRow) {
  return r.signals.reduce((s, x) => s + (x.tone === 'bad' ? 100 : x.tone === 'warn' ? 10 : 1), 0);
}
function cmpBig(a: bigint | null, b: bigint | null) {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return a > b ? 1 : -1;
}

export default async function SalesCrm({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const month = parseMonth(sp.m) ?? (await defaultMonth(sql, user.tenant_id));
  const view = sp.view === 'board' ? 'board' : 'table';
  const sortKey = sp.sort && SORTS[sp.sort] ? sp.sort : 'attention';
  const stage = sp.stage && (ALL_STAGES as readonly string[]).includes(sp.stage) ? sp.stage : '';
  const q = (sp.q ?? '').trim().toLowerCase();
  const attn = sp.attn === '1';
  // Список по умолчанию сгруппирован: активные и неактивные (этап «Не работаем»).
  const grouped = sp.group !== 'off';
  const fold = new Set<string>((sp.fold ?? '').split(',').filter((f) => f === 'active' || f === 'inactive'));

  const funnel = await salesRows(sql, user.tenant_id, month);
  const weights = await getWeights(sql, user.tenant_id);
  const bizRows = await sql`select counterparty_id, business from counterparty_profiles where tenant_id = ${user.tenant_id}`;
  const scoreBy = new Map(bizRows.map((b) => [b.counterparty_id as string, scoreOf(b.business as Biz, weights)]));
  const all = funnel.filter((r) => r.is_client);   // показатели территорий — только клиенты
  const candidates = funnel.filter((r) => !r.is_client);
  const rows = funnel
    .filter((r) => (stage ? r.stage === stage || view === 'board' : r.stage !== 'declined'))
    .filter((r) => !q || r.name.toLowerCase().includes(q) || (r.territory ?? '').toLowerCase().includes(q))
    .filter((r) => !stage || view === 'board' || r.stage === stage)
    .filter((r) => !attn || needsAttention(r))
    .sort(SORTS[sortKey].cmp);

  // Сводка по тенговым дистрибьюторам: АКБ и средняя продажа в точку имеют смысл в одной валюте.
  const kzt = all.filter((r) => r.currency === 'KZT');
  const sum = (xs: SalesRow[], f: (r: SalesRow) => number | null) => xs.reduce((s, r) => s + (f(r) ?? 0), 0);
  const akbNow = sum(kzt, (r) => r.akb);
  const akbPrev = sum(kzt.filter((r) => r.akb !== null), (r) => r.akb_prev);
  const withSales = kzt.filter((r) => r.akb && r.sellout !== null);
  const soCents = withSales.reduce((s, r) => s + toCents(r.sellout), 0n);
  const soAkb = withSales.reduce((s, r) => s + (r.akb ?? 0), 0);
  const avgAll = soAkb ? soCents / BigInt(soAkb) : null;
  const withOkb = kzt.filter((r) => r.okb && r.akb !== null);
  const coverage = withOkb.length ? Math.round((sum(withOkb, (r) => r.akb) / sum(withOkb, (r) => r.okb)) * 1000) / 10 : null;
  const today = todayKz();
  const actionsDue = funnel.filter((r) => r.stage !== 'declined' && r.next_action_date && r.next_action_date <= today).length;
  const attention = funnel.filter((r) => r.stage !== 'declined' && needsAttention(r)).length;
  const noData = all.filter((r) => r.akb === null && !isIdleStage(r.stage)).length;

  const params = { m: month.slice(0, 7), view, sort: sortKey, stage, q: sp.q, attn: attn ? '1' : undefined, group: grouped ? undefined : 'off', fold: [...fold].join(',') || undefined };
  const toggleFold = (g: string) => { const f = new Set(fold); if (f.has(g)) f.delete(g); else f.add(g); return [...f].join(',') || undefined; };
  const groups = grouped
    ? [
        { key: 'active', label: 'Активные', rows: rows.filter((r) => !isInactiveStage(r.stage)) },
        { key: 'inactive', label: 'Неактивные — не работаем', rows: rows.filter((r) => isInactiveStage(r.stage)) },
      ].filter((g) => g.rows.length)
    : [{ key: '', label: '', rows }];
  const href = (patch: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...params, ...patch })) if (v) u.set(k, v);
    return `/manager/sales?${u}`;
  };

  const cards: BoardCard[] = rows.map((r) => ({
    id: r.id, name: r.name, stage: r.stage, territory: r.territory,
    candidate: !r.is_client,
    score: scoreBy.get(r.id) ? scoreBy.get(r.id)!.total.toLocaleString('ru-RU', { minimumFractionDigits: 1 }) : null,
    category: scoreBy.get(r.id)?.category ?? null,
    akb: fmtInt(r.akb), akbDelta: deltaPct(r.akb, r.akb_prev),
    avg: r.avg !== null ? fmtMoneyRound(r.avg, r.currency) : '—',
    coverage: r.coverage,
    nextAction: r.next_action, nextDate: r.next_action_date ? fmtDate(r.next_action_date) : null,
    nextLate: !!r.next_action_date && r.next_action_date < today, nextToday: r.next_action_date === today,
    signals: r.signals.filter((s) => s.tone !== 'info' && !s.text.startsWith('Действие')).slice(0, 2),
  }));

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>CRM — воронка</h1>
          <p className="muted" style={{ margin: 0 }}>От кандидата до клиента: кандидатов {candidates.filter((r) => r.stage !== 'declined').length}, клиентов {all.length}. Показатели территорий клиентов за {monthLabel(month)}: АКБ, покрытие, средняя продажа в точку; следующий шаг по каждому.</p>
        </div>
        <div className="row">
          <MonthPicker month={month} keep={{ view, sort: sortKey, stage, q: sp.q, attn: attn ? '1' : undefined, group: params.group, fold: params.fold }} />
          <Link href="/manager/sales/new" className="btn primary">Добавить кандидата</Link>
        </div>
      </div>

      <Flash ok={sp.ok} error={sp.err} />

      <div className="tiles">
        <div className="tile">
          <div className="label">АКБ, точек (₸)</div>
          <div className="value">{fmtInt(akbNow)} <Delta now={akbNow} prev={akbPrev || null} /></div>
          <div className="hint">сумма активных точек тенговых дистрибьюторов</div>
        </div>
        <div className="tile">
          <div className="label">Средняя продажа в точку</div>
          <div className="value">{avgAll !== null ? fmtMoneyRound(avgAll, 'KZT') : '—'}</div>
          <div className="hint">sell-out ÷ АКБ за месяц, ₸</div>
        </div>
        <div className="tile">
          <div className="label">Покрытие ОКБ</div>
          <div className="value">{coverage !== null ? `${coverage.toLocaleString('ru-RU')}%` : '—'}</div>
          <div className="hint">АКБ ÷ все точки территории</div>
        </div>
        <Link href={href({ attn: attn ? undefined : '1', view: 'table' })} className={`tile tile-link ${attention ? 'warn' : ''}`}>
          <div className="label">Требуют действия</div>
          <div className="value">{attention}</div>
          <div className="hint">{attn ? 'показаны только они — снять фильтр' : `действий на сегодня и просрочено: ${actionsDue}`}</div>
        </Link>
        {noData > 0 && (
          <div className="tile">
            <div className="label">Нет данных АКБ</div>
            <div className="value">{noData}</div>
            <div className="hint">внесите в карточке клиента</div>
          </div>
        )}
      </div>

      <div className="row">
        <div className="seg" role="group" aria-label="Вид">
          <Link href={href({ view: 'table' })} aria-current={view === 'table' ? 'page' : undefined}>Таблица</Link>
          <Link href={href({ view: 'board' })} aria-current={view === 'board' ? 'page' : undefined}>Доска</Link>
        </div>
        {view === 'table' && (
          <div className="seg" role="group" aria-label="Группировка">
            <Link href={href({ group: undefined })} aria-current={grouped ? 'page' : undefined}>Активные / неактивные</Link>
            <Link href={href({ group: 'off', fold: undefined })} aria-current={!grouped ? 'page' : undefined}>Без группировки</Link>
          </div>
        )}
        <form className="row" method="get" style={{ flex: 1 }}>
          {Object.entries({ m: params.m, view, sort: sortKey, attn: params.attn, group: params.group, fold: params.fold }).map(([k, v]) => (v ? <input key={k} type="hidden" name={k} value={v} /> : null))}
          <input name="q" defaultValue={sp.q ?? ''} placeholder="Контрагент или территория" style={{ flex: '1 1 200px', maxWidth: 320 }} />
          {view === 'table' && (
            <select name="stage" defaultValue={stage}>
              <option value="">Все этапы</option>
              {ALL_STAGES.map((s) => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}
            </select>
          )}
          <select name="sort" defaultValue={sortKey}>
            {Object.entries(SORTS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </select>
          <button className="btn">Применить</button>
        </form>
      </div>

      {funnel.length === 0 ? (
        <div className="card"><Empty>В воронке пока никого. Добавьте кандидата — после заполнения анкеты балл оценки посчитается сам.</Empty></div>
      ) : view === 'board' ? (
        <SalesBoard
          cards={cards}
          columns={STAGES.map((s) => ({ key: s, label: STAGE_LABEL[s], hint: STAGE_HINT[s], candidate: isCandidateStage(s) }))}
        />
      ) : (
        <div className="card flush">
          {rows.length === 0 ? <Empty>Под фильтр никто не попал.</Empty> : (
            <div className="table-wrap"><table className="data crm">
              <thead><tr>
                <th>Контрагент</th>
                <th className="num"><Link href={href({ sort: 'akb' })}>АКБ</Link></th>
                <th className="num hide-sm">Покрытие</th>
                <th className="num"><Link href={href({ sort: 'avg' })}>Ср. в точку</Link></th>
                <th className="num hide-sm"><Link href={href({ sort: 'shipped' })}>Отгружено</Link></th>
                <th className="hide-sm">Последний заказ</th>
                <th><Link href={href({ sort: 'next' })}>Следующий шаг</Link></th>
                <th className="hide-sm">Сигналы</th>
              </tr></thead>
              {groups.map((g) => (
              <tbody key={g.key}>
                {g.key && (
                  <tr className="group-row">
                    <th colSpan={8} style={{ background: 'var(--accent-soft)', color: 'var(--ink)' }}>
                      <Link href={href({ fold: toggleFold(g.key) })} style={{ color: 'inherit' }}>
                        {fold.has(g.key) ? '▸' : '▾'} {g.label} <span className="muted">· {g.rows.length}</span>
                      </Link>
                    </th>
                  </tr>
                )}
                {!fold.has(g.key) && g.rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link href={`/manager/sales/client/${r.id}?m=${params.m}`}><strong>{r.name}</strong></Link>
                      <div className="small muted row" style={{ gap: 6 }}>
                        <StageBadge stage={r.stage} />
                        {!r.is_client && scoreBy.get(r.id) && <><span>балл {scoreBy.get(r.id)!.total.toLocaleString('ru-RU', { minimumFractionDigits: 1 })}</span><CategoryBadge cat={scoreBy.get(r.id)!.category} /></>}
                        {[r.territory, r.currency !== 'KZT' && r.currency, r.owner_name].filter(Boolean).join(' · ')}
                      </div>
                    </td>
                    <td className="num">
                      {fmtInt(r.akb)}
                      <div className="small"><Delta now={r.akb} prev={r.akb_prev} /></div>
                    </td>
                    <td className="num hide-sm">
                      {r.coverage !== null ? `${r.coverage.toLocaleString('ru-RU')}%` : '—'}
                      {r.okb !== null && <div className="small muted">из {fmtInt(r.okb)}</div>}
                    </td>
                    <td className="num">
                      {r.avg !== null ? fmtMoneyRound(r.avg, r.currency) : '—'}
                      <div className="small"><Delta now={r.avg} prev={r.avg_prev} /></div>
                    </td>
                    <td className="num hide-sm">
                      {toCents(r.shipped) !== 0n ? fmtMoneyRound(r.shipped, r.currency) : '—'}
                      <div className="small muted">заказов: {r.orders_month}</div>
                    </td>
                    <td className="hide-sm small">
                      {r.last_order ? <>{fmtDate(r.last_order)}<div className="muted">{r.days_since_order === 0 ? 'сегодня' : `${r.days_since_order} дн. назад`}</div></> : <span className="muted">не было</span>}
                    </td>
                    <td className="small" style={{ maxWidth: 240 }}>
                      {r.next_action ? (
                        <>
                          <div>{r.next_action}</div>
                          {r.next_action_date && (
                            <span className={`badge ${r.next_action_date < today ? 'bad' : r.next_action_date === today ? 'warn' : ''}`}>
                              {r.next_action_date < today ? 'просрочено ' : r.next_action_date === today ? 'сегодня ' : ''}{fmtDate(r.next_action_date)}
                            </span>
                          )}
                        </>
                      ) : <Link href={`/manager/sales/client/${r.id}?m=${params.m}#next`} className="muted">назначить →</Link>}
                    </td>
                    <td className="hide-sm"><Signals items={r.signals.filter((s) => !s.text.startsWith('Действие') && s.text !== 'Нет следующего шага')} /></td>
                  </tr>
                ))}
              </tbody>
              ))}
            </table></div>
          )}
        </div>
      )}
      <p className="small muted" style={{ margin: 0 }}>
        АКБ — точки, купившие продукцию хотя бы раз за месяц; ОКБ — все точки территории; средняя продажа в точку = sell-out ÷ АКБ.
        Стрелки — изменение к прошлому месяцу ({monthLabel(addMonths(month, -1))}). Пока sell-out не загружается, показатели вносит менеджер в карточке клиента.
      </p>
    </div>
  );
}
