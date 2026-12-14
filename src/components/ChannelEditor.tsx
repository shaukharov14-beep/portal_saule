'use client';
import { useState } from 'react';
import { channelPrice, channelSums, type ChannelItem } from '@/lib/pricing-calc';

type Row = { name: string; pct: string; kind: 'markup' | 'share'; invoice: boolean };

const fmt = (v: number) => v.toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const toNum = (s: string) => { const n = Number(s.replace(',', '.').trim()); return Number.isFinite(n) ? n : 0; };

/**
 * Статьи канала с живым примером расчёта. В режиме calc — просто калькулятор (поля без имён, ничего не сохраняется).
 * Цена канала = БЦЗ × (1 + надбавки) ÷ (1 − заложенные %).
 */
export function ChannelEditor({ items, roundTo = 0.01, exampleBase = 100, exampleName, calc = false }: {
  items: ChannelItem[]; roundTo?: number; exampleBase?: number; exampleName?: string; calc?: boolean;
}) {
  const [rows, setRows] = useState<Row[]>(() => (items.length ? items : [{ name: '', pct: 0, kind: 'share' as const }])
    .map((i) => ({ name: i.name, pct: i.pct ? String(i.pct).replace('.', ',') : '', kind: i.kind, invoice: !!i.invoice })));
  const [base, setBase] = useState(String(exampleBase).replace('.', ','));
  const [step, setStep] = useState(roundTo);

  const parsed: ChannelItem[] = rows.filter((r) => r.pct.trim() !== '').map((r) => ({ name: r.name || 'Без названия', pct: toNum(r.pct), kind: r.kind, invoice: r.kind === 'share' && r.invoice }));
  const s = channelSums(parsed);
  const b = toNum(base);
  const valid = s.share < 90;
  const p = valid ? channelPrice(b, parsed, step) : null;
  const naive = Math.round(b * (1 + s.markup / 100) * (1 + s.share / 100) * 100) / 100;
  const naiveLeft = Math.round(naive * (1 - s.share / 100) * 100) / 100;

  const set = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const nm = (i: number, f: string) => (calc ? undefined : `it_${i}_${f}`);

  return (
    <div className="channel-editor">
      <div className="stack" style={{ gap: 8 }}>
        {!calc && <input type="hidden" name="count" value={rows.length} />}
        {!calc && <input type="hidden" name="round_to" value={step} />}
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr><th>Статья</th><th className="num">%</th><th>Как учитывается</th><th>Накладная</th><th /></tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <td><input name={nm(i, 'name')} value={r.name} onChange={(e) => set(i, { name: e.target.value })} placeholder="Например, коммерческие условия сети" style={{ width: '100%', minWidth: 160 }} aria-label="Статья" /></td>
                  <td className="num"><input name={nm(i, 'pct')} className="qty" inputMode="decimal" value={r.pct} onChange={(e) => set(i, { pct: e.target.value })} style={{ width: 70 }} aria-label="Процент" /></td>
                  <td>
                    <select name={nm(i, 'kind')} value={r.kind} onChange={(e) => set(i, { kind: e.target.value as Row['kind'] })} aria-label="Как учитывается">
                      <option value="share">в цену: % от цены</option>
                      <option value="markup">надбавка: +% к БЦЗ</option>
                    </select>
                  </td>
                  <td>
                    {r.kind === 'share'
                      ? <label className="row small" style={{ gap: 6 }}><input type="checkbox" name={nm(i, 'invoice')} checked={r.invoice} onChange={(e) => set(i, { invoice: e.target.checked })} /> скидка</label>
                      : <span className="small muted">—</span>}
                  </td>
                  <td><button type="button" className="btn small" onClick={() => setRows((rs) => rs.filter((_, k) => k !== i))} aria-label="Удалить статью">×</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="row">
          <button type="button" className="btn small" onClick={() => setRows((rs) => [...rs, { name: '', pct: '', kind: 'share', invoice: false }])}>+ Статья</button>
          <label className="row small" style={{ gap: 6 }}>Округлять цену до
            <select value={step} onChange={(e) => setStep(Number(e.target.value))}>
              <option value={0.01}>тиын</option><option value={1}>1 ₸</option><option value={5}>5 ₸</option><option value={10}>10 ₸</option>
            </select>
          </label>
        </div>
      </div>

      <div className="card calc-preview">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <strong>Пример расчёта</strong>
          <label className="row small" style={{ gap: 6 }}>БЦЗ, ₸
            <input className="qty" inputMode="decimal" value={base} onChange={(e) => setBase(e.target.value)} style={{ width: 90 }} aria-label="Базовая цена для примера" />
          </label>
        </div>
        {exampleName && <div className="small muted">{exampleName}</div>}
        {!valid ? (
          <div className="alert bad" style={{ marginTop: 10 }}>Заложено {fmt(s.share)}% от цены — должно быть меньше 90%.</div>
        ) : p && (
          <table className="calc-lines">
            <tbody>
              <tr><td>Базовая цена завода</td><td className="num">{fmt(b)} ₸</td></tr>
              {parsed.filter((i) => i.kind === 'markup').map((i, k) => (
                <tr key={'m' + k} className="muted"><td>+ {i.name}, {fmt(i.pct)}% от БЦЗ</td><td className="num">+{fmt(b * i.pct / 100)} ₸</td></tr>
              ))}
              {s.markup > 0 && <tr><td>Должно остаться заводу</td><td className="num">{fmt(p.net)} ₸</td></tr>}
              <tr className="total"><td>Цена канала (прайс) = {fmt(p.net)} ÷ (1 − {fmt(s.share)}%)</td><td className="num">{fmt(p.list)} ₸</td></tr>
              {p.invoice !== null && <tr className="total"><td>Цена в накладной (−{fmt(s.invoice)}%)</td><td className="num">{fmt(p.invoice)} ₸</td></tr>}
              {parsed.filter((i) => i.kind === 'share').map((i, k) => (
                <tr key={'s' + k} className="muted"><td>− {i.name}, {fmt(i.pct)}% от цены{i.invoice ? ' (в накладной)' : ''}</td><td className="num">−{fmt(p.list * i.pct / 100)} ₸</td></tr>
              ))}
              {s.share > 0 && <tr className="total"><td>Остаётся заводу после всех расходов</td><td className="num">{fmt(p.list * (1 - s.share / 100))} ₸</td></tr>}
            </tbody>
          </table>
        )}
        {valid && s.share > 0 && (
          <p className="small" style={{ margin: '10px 0 0', color: 'var(--ink-2)' }}>
            Если бы просто сделали наценку +{fmt(s.share)}%: цена {fmt(naive)} ₸, после расходов {fmt(s.share)}% от неё останется {fmt(naiveLeft)} ₸ —
            на <strong style={{ color: 'var(--bad)' }}>{fmt(Math.round((p!.net - naiveLeft) * 100) / 100)} ₸</strong> меньше нужного.
          </p>
        )}
      </div>
    </div>
  );
}
