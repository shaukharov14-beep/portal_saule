/** Выполнение плана: процент с цветом. expected — доля прошедшего месяца: в текущем месяце 50% к 15-му числу — это «по плану». */
export function PlanPct({ value, expected = 1 }: { value: number | null; expected?: number }) {
  if (value === null) return <span className="muted">—</span>;
  const base = Math.max(expected, 0.01);
  const tone = value >= base ? 'ok' : value >= base * 0.8 ? 'warn' : 'bad';
  return <span className={`badge ${tone}`} title={expected < 1 ? `ожидаемо к сегодняшнему дню: ${Math.round(expected * 100)}%` : undefined}>{Math.round(value * 100)}%</span>;
}

/** Полоса выполнения с отметкой «где должны быть сегодня». */
export function PlanBar({ value, expected = 1 }: { value: number | null; expected?: number }) {
  if (value === null) return null;
  return (
    <div className="progress" aria-hidden style={{ marginTop: 6 }}>
      <span style={{ width: `${Math.min(value, 1) * 100}%` }} />
      {expected < 1 && <i style={{ left: `${expected * 100}%` }} />}
    </div>
  );
}

export const fmtTons = (kg: number | null) =>
  kg === null ? '—' : (kg / 1000).toLocaleString('ru-RU', { minimumFractionDigits: kg < 10_000 ? 2 : 1, maximumFractionDigits: kg < 10_000 ? 2 : 1 });
