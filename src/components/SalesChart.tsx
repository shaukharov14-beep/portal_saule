import { MONTHS_SHORT, num, pct } from '@/lib/fmt';

type Month = { m: number; fact: number; base: number; plan: number; hasFact: boolean };

/**
 * Помесячно, т: факт — столбики (фирменный зелёный) с подписью значения, план — линия с точками,
 * прошлый год — пунктир. Рисуется на сервере. Те же числа — в таблице: для экранного диктора
 * она скрыта визуально, на узком экране показывается вместо графика.
 */
export function SalesChart({ months, year, partialMonth }: { months: Month[]; year: number; partialMonth?: number }) {
  const W = 1100, H = 220, L = 44, R = 8, T = 22, B = 24;
  const t = (kg: number) => kg / 1000;
  const max = Math.max(1, ...months.map((x) => Math.max(t(x.fact), t(x.plan), t(x.base))));
  const step = niceStep(max / 3);
  const top = Math.ceil(max / step) * step;
  const y = (v: number) => T + (H - T - B) * (1 - v / top);
  const bw = (W - L - R) / 12;
  const cx = (i: number) => L + bw * i + bw / 2;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const line = (f: (x: Month) => number) => months.map((x, i) => `${i ? 'L' : 'M'}${cx(i).toFixed(1)},${y(t(f(x))).toFixed(1)}`).join(' ');
  const hasBase = months.some((x) => x.base > 0);

  return (
    <figure className="chart">
      <div className="chart-legend" aria-hidden="true">
        <span><i className="sw fact" />Факт {year}</span>
        {hasBase && <span><i className="sw plan" />План</span>}
        {hasBase && <span><i className="sw base" />Факт {year - 1}</span>}
        {partialMonth && <span className="muted">{MONTHS_SHORT[partialMonth - 1]} — месяц ещё идёт</span>}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
        {ticks.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="grid" />
            <text x={L - 8} y={y(v)} dy="0.35em" textAnchor="end">{num(v)}</text>
          </g>
        ))}
        {hasBase && <path d={line((x) => x.base)} className="base" />}
        {months.map((x, i) => x.hasFact && x.fact > 0 && (
          <g key={i}>
            <rect x={cx(i) - bw * 0.3} width={bw * 0.6} y={y(t(x.fact))} height={y(0) - y(t(x.fact))} rx={2}
              className={`bar ${partialMonth === i + 1 ? 'partial' : ''}`} />
          </g>
        ))}
        {hasBase && <path d={line((x) => x.plan)} className="plan" />}
        {hasBase && months.map((x, i) => <circle key={i} cx={cx(i)} cy={y(t(x.plan))} r={3} className="plan-dot" />)}
        {months.map((x, i) => x.hasFact && x.fact > 0 && (
          <text key={i} x={cx(i)} y={y(t(x.fact)) - 7} textAnchor="middle" className="val">{num(t(x.fact), 1)}</text>
        ))}
        {months.map((x, i) => <text key={i} x={cx(i)} y={H - 6} textAnchor="middle">{MONTHS_SHORT[i]}</text>)}
      </svg>
      <div className="chart-table"><table className="data dense">
        <caption>Отгрузки по месяцам {year}, тонны</caption>
        <thead><tr><th>Месяц</th><th className="num">Факт</th>{hasBase && <><th className="num">План</th><th className="num">% плана</th><th className="num">{year - 1}</th></>}</tr></thead>
        <tbody>
          {months.filter((x) => x.hasFact || x.plan > 0).map((x) => (
            <tr key={x.m}>
              <td>{MONTHS_SHORT[x.m - 1]}{partialMonth === x.m && <span className="small muted"> · идёт</span>}</td>
              <td className="num">{x.hasFact ? num(t(x.fact), 1) : '—'}</td>
              {hasBase && <>
                <td className="num">{num(t(x.plan), 1)}</td>
                <td className="num">{x.hasFact && x.plan > 0 && partialMonth !== x.m ? pct(x.fact / x.plan) : '—'}</td>
                <td className="num">{num(t(x.base), 1)}</td>
              </>}
            </tr>
          ))}
        </tbody>
      </table></div>
    </figure>
  );
}

function niceStep(raw: number) {
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  const f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}
