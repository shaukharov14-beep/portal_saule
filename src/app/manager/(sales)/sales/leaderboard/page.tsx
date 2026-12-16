import Link from 'next/link';
import { MonthPicker } from '@/components/Sales';
import { Empty } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtInt, fmtMoneyRound } from '@/lib/money';
import { addMonths, defaultMonth, deltaPct, isIdleStage, monthLabel, parseMonth, salesRows, type SalesRow } from '@/lib/portal/crm';

type Entry = { row: SalesRow; value: number; label: string; sub?: string; prevRank?: number | null };

/** Места по убыванию; равные значения делят место. */
function ranked<T extends { value: number }>(xs: T[]): (T & { rank: number })[] {
  const s = [...xs].sort((a, b) => b.value - a.value);
  let rank = 0;
  return s.map((x, i) => {
    if (i === 0 || x.value !== s[i - 1].value) rank = i + 1;
    return { ...x, rank };
  });
}

function Board({ title, hint, entries, month }: { title: string; hint: string; entries: Entry[]; month: string }) {
  const list = ranked(entries);
  const max = Math.max(...list.map((e) => Math.abs(e.value)), 0);
  return (
    <section className="card flush">
      <h2>{title}</h2>
      <p className="small muted" style={{ padding: '0 20px', margin: '-6px 0 8px' }}>{hint}</p>
      {list.length === 0 ? <Empty>Нет данных за месяц.</Empty> : (
        <ol className="lb">
          {list.map((e) => {
            const move = e.prevRank ? e.prevRank - e.rank : null;
            return (
              <li key={e.row.id} className={e.rank <= 3 ? `top top${e.rank}` : undefined}>
                <span className="lb-rank" aria-label={`место ${e.rank}`}>{e.rank}</span>
                <div className="lb-body">
                  <div className="lb-line">
                    <Link href={`/manager/sales/client/${e.row.id}?m=${month.slice(0, 7)}`} className="lb-name">{e.row.name}</Link>
                    <span className="lb-value">{e.label}</span>
                  </div>
                  <div className="lb-bar" title={`${e.row.name}: ${e.label}`}>
                    <span style={{ width: `${max ? Math.max(2, (Math.abs(e.value) / max) * 100) : 0}%` }} className={e.value < 0 ? 'neg' : undefined} />
                  </div>
                  <div className="small muted lb-sub">
                    {e.sub}
                    {move !== null && move !== 0 && (
                      <span className={`delta ${move > 0 ? 'up' : 'down'}`}> {move > 0 ? `▲ ${move}` : `▼ ${-move}`} к прошлому месяцу</span>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

export default async function Leaderboard({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const month = parseMonth(sp.m) ?? (await defaultMonth(sql, user.tenant_id));
  const prevMonth = addMonths(month, -1);
  const clientsOnly = (rows: SalesRow[]) => rows.filter((r) => r.is_client);
  const [now, prev] = (await Promise.all([salesRows(sql, user.tenant_id, month), salesRows(sql, user.tenant_id, prevMonth)])).map(clientsOnly);

  const currencies = [...new Set(now.filter((r) => r.akb !== null).map((r) => r.currency))].sort((a, b) => (a === 'KZT' ? -1 : b === 'KZT' ? 1 : a.localeCompare(b)));
  const cur = sp.cur && currencies.includes(sp.cur) ? sp.cur : (currencies[0] ?? 'KZT');
  const inCur = (rows: SalesRow[]) => rows.filter((r) => r.currency === cur && r.akb !== null && !isIdleStage(r.stage));
  const rows = inCur(now);
  const prevRows = inCur(prev);

  const rankMap = (xs: { row: SalesRow; value: number }[]) => new Map(ranked(xs).map((e) => [e.row.id, e.rank]));
  const akbPrevRank = rankMap(prevRows.map((r) => ({ row: r, value: r.akb ?? 0 })));
  const avgPrevRank = rankMap(prevRows.filter((r) => r.avg !== null).map((r) => ({ row: r, value: Number(r.avg) })));

  const akb: Entry[] = rows.map((r) => ({
    row: r, value: r.akb ?? 0, label: `${fmtInt(r.akb)} точек`,
    sub: r.coverage !== null ? `покрытие ${r.coverage.toLocaleString('ru-RU')}% из ${fmtInt(r.okb)}` : r.territory ?? undefined,
    prevRank: akbPrevRank.get(r.id) ?? null,
  }));
  // Сравнение средних — в целых сотых (bigint → number безопасно для сумм до 90 трлн).
  const avg: Entry[] = rows.filter((r) => r.avg !== null).map((r) => ({
    row: r, value: Number(r.avg), label: fmtMoneyRound(r.avg, r.currency),
    sub: `sell-out ${fmtMoneyRound(r.sellout, r.currency)} ÷ ${fmtInt(r.akb)} точек`,
    prevRank: avgPrevRank.get(r.id) ?? null,
  }));
  const growth: Entry[] = rows.filter((r) => r.akb_prev !== null && r.akb_prev > 0).map((r) => {
    const d = deltaPct(r.akb, r.akb_prev) ?? 0;
    const diff = (r.akb ?? 0) - (r.akb_prev ?? 0);
    return {
      row: r, value: d, label: `${d > 0 ? '+' : d < 0 ? '−' : ''}${Math.abs(d).toLocaleString('ru-RU')}%`,
      sub: `${fmtInt(r.akb_prev)} → ${fmtInt(r.akb)} (${diff > 0 ? '+' : diff < 0 ? '−' : ''}${fmtInt(Math.abs(diff))} точек)`,
    };
  });

  const missing = now.filter((r) => r.currency === cur && r.akb === null && !isIdleStage(r.stage));

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Лидерборд</h1>
          <p className="muted" style={{ margin: 0 }}>Рейтинг дистрибьюторов за {monthLabel(month)}: активная клиентская база и средняя продажа в точку.</p>
        </div>
        <MonthPicker month={month} keep={{ cur }} />
      </div>
      {currencies.length > 1 && (
        <nav className="seg" aria-label="Валюта договоров">
          {currencies.map((c) => (
            <Link key={c} href={`/manager/sales/leaderboard?m=${month.slice(0, 7)}&cur=${c}`} aria-current={c === cur ? 'page' : undefined}>
              {c === 'KZT' ? 'Казахстан, ₸' : `Экспорт, ${c}`}
            </Link>
          ))}
        </nav>
      )}
      <div className="lb-grid">
        <Board title="АКБ" hint="Активные точки: купили хотя бы раз за месяц" entries={akb} month={month} />
        <Board title="Средняя продажа в точку" hint="Sell-out за месяц ÷ АКБ" entries={avg} month={month} />
        <Board title="Рост АКБ" hint={`Изменение к прошлому месяцу (${monthLabel(prevMonth)})`} entries={growth} month={month} />
      </div>
      {missing.length > 0 && (
        <div className="alert info">
          Нет показателей за {monthLabel(month)}: {missing.map((r, i) => (
            <span key={r.id}>{i > 0 && ', '}<Link href={`/manager/sales/client/${r.id}?m=${month.slice(0, 7)}#stats`}>{r.name}</Link></span>
          ))}. Они не участвуют в рейтинге.
        </div>
      )}
    </div>
  );
}
