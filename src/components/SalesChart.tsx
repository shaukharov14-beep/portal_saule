import { MONTHS_SHORT, num } from '@/lib/fmt';

type Month = { m: number; fact: number; base: number; plan: number; hasFact: boolean };

/** Помесячно, т: факт — столбики, план — линия с точками, прошлый год — пунктир. Рисуется на сервере. */
export function SalesChart({ months, year }: { months: Month[]; year: number }) {
  const W = 760, H = 250, L = 46, R = 10, T = 12, B = 26;
  const t = (kg: number) => kg / 1000;
  const max = Math.max(1, ...months.map((x) => Math.max(t(x.fact), t(x.plan), t(x.base))));
  const step = niceStep(max / 4);
  const top = Math.ceil(max / step) * step;
  const y = (v: number) => T + (H - T - B) * (1 - v / top);
  const bw = (W - L - R) / 12;
  const cx = (i: number) => L + bw * i + bw / 2;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const line = (f: (x: Month) => number) => months.map((x, i) => `${i ? 'L' : 'M'}${cx(i).toFixed(1)},${y(t(f(x))).toFixed(1)}`).join(' ');
  const hasBase = months.some((x) => x.base > 0);

  return (
    <figure className="chart">
      <div className="chart-legend">
        <span><i className="sw fact" />Факт {year}</span>
        {hasBase && <span><i className="sw plan" />План</span>}
        {hasBase && <span><i className="sw base" />Факт {year - 1}</span>}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Продажи по месяцам ${year}, тонны`}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="grid" />
            <text x={L - 6} y={y(v)} dy="0.35em" textAnchor="end">{num(v)}</text>
          </g>
        ))}
        {months.map((x, i) => x.hasFact && x.fact > 0 && (
          <rect key={i} x={cx(i) - bw * 0.32} width={bw * 0.64} y={y(t(x.fact))} height={y(0) - y(t(x.fact))} rx={2} className="bar">
            <title>{`${MONTHS_SHORT[i]} ${year}: факт ${num(t(x.fact), 1)} т${x.plan ? `, план ${num(t(x.plan), 1)} т (${num((x.fact / x.plan) * 100)}%)` : ''}`}</title>
          </rect>
        ))}
        {hasBase && <path d={line((x) => x.base)} className="base" />}
        {hasBase && <path d={line((x) => x.plan)} className="plan" />}
        {hasBase && months.map((x, i) => (
          <circle key={i} cx={cx(i)} cy={y(t(x.plan))} r={3} className="plan-dot">
            <title>{`${MONTHS_SHORT[i]}: план ${num(t(x.plan), 1)} т, факт ${year - 1}: ${num(t(x.base), 1)} т`}</title>
          </circle>
        ))}
        {months.map((x, i) => <text key={i} x={cx(i)} y={H - 8} textAnchor="middle">{MONTHS_SHORT[i]}</text>)}
      </svg>
    </figure>
  );
}

function niceStep(raw: number) {
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  const f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}
