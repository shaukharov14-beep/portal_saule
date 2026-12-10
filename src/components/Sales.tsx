import { deltaPct, monthLabel, STAGE_LABEL, STAGE_TONE, type Signal } from '@/lib/portal/crm';

export function StageBadge({ stage }: { stage: string }) {
  return <span className={`badge ${STAGE_TONE[stage] ?? ''}`}>{STAGE_LABEL[stage] ?? stage}</span>;
}

/** Изменение к прошлому месяцу: ▲ +12% / ▼ −5%. Цвет — только вместе со стрелкой и знаком. */
export function Delta({ now, prev, suffix = '%' }: { now: number | bigint | null; prev: number | bigint | null; suffix?: string }) {
  const d = deltaPct(now, prev);
  if (d === null) return null;
  const cls = d > 0 ? 'up' : d < 0 ? 'down' : 'flat';
  const sign = d > 0 ? '▲ +' : d < 0 ? '▼ −' : '';
  return <span className={`delta ${cls}`} title="к прошлому месяцу">{sign}{Math.abs(d).toLocaleString('ru-RU')}{suffix}</span>;
}

export function Signals({ items, limit = 3 }: { items: Signal[]; limit?: number }) {
  if (!items.length) return <span className="badge ok">Всё в порядке</span>;
  const shown = items.slice(0, limit);
  return (
    <span className="signals">
      {shown.map((s) => <span key={s.text} className={`badge ${s.tone}`}>{s.text}</span>)}
      {items.length > limit && <span className="badge" title={items.slice(limit).map((s) => s.text).join('\n')}>+{items.length - limit}</span>}
    </span>
  );
}

/** Выбор месяца (GET-форма): остальные параметры адреса сохраняются скрытыми полями. */
export function MonthPicker({ month, keep = {} }: { month: string; keep?: Record<string, string | undefined> }) {
  return (
    <form className="row" method="get">
      {Object.entries(keep).map(([k, v]) => (v ? <input key={k} type="hidden" name={k} value={v} /> : null))}
      <label className="field" style={{ gridAutoFlow: 'column', alignItems: 'center', gap: 8 }}>
        <span>Месяц</span>
        <input type="month" name="m" defaultValue={month.slice(0, 7)} />
      </label>
      <button className="btn">Показать</button>
    </form>
  );
}

export { monthLabel };
