import type { ReactNode } from 'react';

export type BarTone = 'fact' | 'soft' | 'muted' | 'bad' | 'ink';
export type BarRow = {
  key: string;
  label: ReactNode;
  sub?: ReactNode;
  /** Одна или две полосы (например, sell-in и sell-out). Значения — в единицах шкалы. */
  bars: { value: number; tone?: BarTone; title?: string }[];
  /** Подпись справа: то же число словами, для чтения и для экранного диктора. */
  text: ReactNode;
};

/**
 * Горизонтальные полосы, нарисованные на сервере: подпись — полоса — значение.
 * Это таблица: полоса для глаз (скрыта от диктора), значение — в последней колонке.
 * ref — опорная линия (цель, план) в единицах шкалы.
 */
export function BarList({ rows, max, refLine, caption, legend }: {
  rows: BarRow[];
  max?: number;
  refLine?: { value: number; label: string };
  caption: string;
  legend?: { tone: BarTone; label: string }[];
}) {
  const top = Math.max(max ?? 0, refLine?.value ?? 0, ...rows.flatMap((r) => r.bars.map((b) => b.value)), 1e-9);
  const w = (v: number) => `${Math.max(0, Math.min(100, (v / top) * 100)).toFixed(2)}%`;
  return (
    <div className="barlist">
      {(legend || refLine) && (
        <div className="chart-legend" aria-hidden="true">
          {legend?.map((l) => <span key={l.label}><i className={`sw bl-${l.tone}`} />{l.label}</span>)}
          {refLine && <span><i className="sw ref" />{refLine.label}</span>}
        </div>
      )}
      <table>
        <caption className="sr-only">{caption}</caption>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <th scope="row">{r.label}{r.sub && <div className="small muted">{r.sub}</div>}</th>
              <td className="bl-plot" aria-hidden="true">
                <div className="bl-track">
                  {r.bars.map((b, i) => (
                    <span key={i} className={`bl-bar bl-${b.tone ?? 'fact'} ${r.bars.length > 1 ? 'bl-pair' : ''}`} style={{ width: w(b.value) }} title={b.title} />
                  ))}
                  {refLine && <i className="bl-ref" style={{ left: w(refLine.value) }} />}
                </div>
              </td>
              <td className="num">{r.text}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
