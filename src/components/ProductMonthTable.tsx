'use client';

import Link from 'next/link';
import { Fragment, useMemo, useState } from 'react';
import { MONTHS_SHORT, num } from '@/lib/fmt';

export type PMRow = {
  key: string; href: string; name: string; category: string;
  /** Значения меры по месяцам, в порядке `months`. */
  byMonth: number[];
  tons: string; amount: string; share: string; growth: string; growthColor?: string; clients: string; perKg: string;
};

const QN = ['I', 'II', 'III', 'IV'];

/**
 * Таблица товаров с промежуточными итогами по кварталам и месяцам — как группировка колонок в Excel:
 * уровни «Итоги / Кварталы / Месяцы» и [+]/[−] у каждого квартала.
 */
export function ProductMonthTable({ months, metric, rows, totals, plain = false }: {
  months: string[]; metric: 'kg' | 'amount'; rows: PMRow[];
  /** Только итоги периода: без колонок по периодам и без сравнения с прошлым годом (отчёт по дням). */
  plain?: boolean;
  totals: { byMonth: number[]; tons: string; amount: string; clients: string; perKg: string; growth: string };
}) {
  const quarters = useMemo(() => {
    const qs: { key: string; label: string; idx: number[] }[] = [];
    months.forEach((m, i) => {
      const y = m.slice(0, 4), q = Math.floor((Number(m.slice(5, 7)) - 1) / 3);
      const key = `${y}-${q}`;
      const last = qs[qs.length - 1];
      if (last?.key === key) last.idx.push(i); else qs.push({ key, label: `${QN[q]} кв. ${y}`, idx: [i] });
    });
    return qs;
  }, [months]);

  const [periods, setPeriods] = useState(true);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const level = !periods ? 1 : open.size === quarters.length ? 3 : open.size === 0 ? 2 : 0;
  const setLevel = (l: 1 | 2 | 3) => {
    setPeriods(l > 1);
    setOpen(l === 3 ? new Set(quarters.map((q) => q.key)) : new Set());
  };
  const toggle = (k: string) => setOpen((s) => {
    const n = new Set(s);
    if (n.has(k)) n.delete(k); else n.add(k);
    return n;
  });

  const unit = metric === 'kg' ? 'т' : 'тыс ₸';
  const fmt = (v: number) => {
    if (!v) return '';
    return metric === 'kg' ? num(v / 1000, Math.abs(v) < 10000 ? 2 : 1) : num(v / 1000, 0);
  };
  const mLabel = (m: string) => MONTHS_SHORT[Number(m.slice(5, 7)) - 1];
  const sum = (vals: number[], idx: number[]) => idx.reduce((s, i) => s + (vals[i] || 0), 0);

  const periodHead = periods && quarters.map((q) => {
    const isOpen = open.has(q.key);
    return (
      <Fragment key={q.key}>
        {isOpen && q.idx.map((i) => <th key={months[i]} className="num pm-month">{mLabel(months[i])}</th>)}
        <th className="num pm-q">
          <button type="button" className="pm-toggle" onClick={() => toggle(q.key)} aria-expanded={isOpen}
            title={isOpen ? 'Свернуть месяцы квартала' : 'Развернуть месяцы квартала'}>{isOpen ? '−' : '+'}</button>
          {q.label}
        </th>
      </Fragment>
    );
  });
  const periodCells = (vals: number[]) => periods && quarters.map((q) => (
    <Fragment key={q.key}>
      {open.has(q.key) && q.idx.map((i) => <td key={months[i]} className="num pm-month">{fmt(vals[i])}</td>)}
      <td className="num pm-q">{fmt(sum(vals, q.idx))}</td>
    </Fragment>
  ));

  return (
    <>
      {!plain && <div className="pm-bar">
        <span className="small muted">Колонки:</span>
        <div className="seg" role="group" aria-label="Уровень колонок">
          <button type="button" aria-pressed={level === 1} onClick={() => setLevel(1)}>Итоги</button>
          <button type="button" aria-pressed={level === 2} onClick={() => setLevel(2)}>Кварталы</button>
          <button type="button" aria-pressed={level === 3} onClick={() => setLevel(3)}>Месяцы</button>
        </div>
        {periods && <span className="small muted">По периодам — {unit}. «+» у квартала раскрывает его месяцы.</span>}
      </div>}
      <div className="table-wrap pm-wrap"><table className="data dense pm">
        <thead><tr>
          <th>#</th><th className="pm-name">Товар</th>
          {!plain && periodHead}
          <th className="num">Тонн</th><th className="num">Сумма с НДС</th><th className="num">Доля</th>
          {!plain && <th className="num">К прошлому году</th>}
          <th className="num" title="Сколько клиентов покупали товар из всех клиентов с покупками">Клиентов</th>
          <th className="num hide-sm">₸/кг</th>
        </tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.key}>
              <td className="small muted">{i + 1}</td>
              <td className="pm-name"><Link href={r.href}>{r.name}</Link><div className="small muted">{r.category}</div></td>
              {!plain && periodCells(r.byMonth)}
              <td className="num">{r.tons}</td>
              <td className="num">{r.amount}</td>
              <td className="num">{r.share}</td>
              {!plain && <td className="num" style={{ color: r.growthColor }}>{r.growth}</td>}
              <td className="num">{r.clients}</td>
              <td className="num hide-sm">{r.perKg}</td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr>
          <td></td><td className="pm-name">Итого</td>
          {!plain && periodCells(totals.byMonth)}
          <td className="num">{totals.tons}</td>
          <td className="num">{totals.amount}</td>
          <td className="num">100%</td>
          {!plain && <td className="num">{totals.growth}</td>}
          <td className="num">{totals.clients}</td>
          <td className="num hide-sm">{totals.perKg}</td>
        </tr></tfoot>
      </table></div>
    </>
  );
}
