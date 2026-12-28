'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { crmMoveStage } from '@/app/actions/crm';

export type BoardCard = {
  id: string; name: string; stage: string; territory: string | null;
  candidate: boolean; score: string | null; category: string | null;
  akb: string; akbDelta: number | null; avg: string; coverage: number | null;
  nextAction: string | null; nextDate: string | null; nextLate: boolean; nextToday: boolean;
  signals: { tone: string; text: string }[];
};

/** Канбан по этапам работы с контрагентом. Карточку перетаскивают в другой столбец — этап меняется и пишется в журнал. */
export function SalesBoard({ cards, columns }: { cards: BoardCard[]; columns: { key: string; label: string; hint: string; candidate: boolean }[] }) {
  const router = useRouter();
  const [local, setLocal] = useState<Record<string, string>>({});
  const [over, setOver] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const board = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [scrollWidth, setScrollWidth] = useState(0);

  // Ширина полосы прокрутки повторяет ширину доски; если все столбцы помещаются — полосы нет.
  useEffect(() => {
    const el = board.current;
    if (!el) return;
    const measure = () => setScrollWidth(el.scrollWidth > el.clientWidth + 1 ? el.scrollWidth : 0);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [columns.length]);

  function sync(from: HTMLDivElement | null, to: HTMLDivElement | null) {
    if (from && to && Math.abs(from.scrollLeft - to.scrollLeft) > 1) to.scrollLeft = from.scrollLeft;
  }

  const stageOf = (c: BoardCard) => local[c.id] ?? c.stage;

  function move(id: string, stage: string) {
    const card = cards.find((c) => c.id === id);
    if (!card || stageOf(card) === stage) return;
    const before = stageOf(card);
    setLocal((m) => ({ ...m, [id]: stage }));
    setError(null);
    start(async () => {
      const res = await crmMoveStage(id, stage);
      if (!res.ok) {
        setLocal((m) => ({ ...m, [id]: before }));
        setError(res.error ?? 'Не удалось сменить этап');
      } else router.refresh();
    });
  }

  return (
    <div className="stack" style={{ gap: 8 }}>
      {error && <div className="alert bad">{error}</div>}
      <div className="board" aria-busy={pending} ref={board} onScroll={() => sync(board.current, bar.current)}>
        {columns.map((col) => {
          const list = cards.filter((c) => stageOf(c) === col.key);
          return (
            <section
              key={col.key}
              className={`board-col ${col.candidate ? 'cand' : ''} ${over === col.key ? 'over' : ''}`}
              onDragOver={(e) => { e.preventDefault(); setOver(col.key); }}
              onDragLeave={() => setOver((o) => (o === col.key ? null : o))}
              onDrop={(e) => { e.preventDefault(); setOver(null); move(e.dataTransfer.getData('text/plain'), col.key); }}
            >
              <header className="board-head">
                <strong>{col.label}</strong> <span className="muted">{list.length}</span>
                <div className="small muted">{col.hint}</div>
              </header>
              {list.map((c) => (
                <article
                  key={c.id}
                  className="board-card"
                  draggable
                  onDragStart={(e) => { e.dataTransfer.setData('text/plain', c.id); e.dataTransfer.effectAllowed = 'move'; }}
                >
                  <Link href={`/manager/sales/client/${c.id}`} className="board-name">{c.name}</Link>
                  {c.territory && <div className="small muted">{c.territory}</div>}
                  {c.candidate ? (
                    <dl className="board-kpi">
                      <div><dt>Балл</dt><dd>{c.score ?? '—'}</dd></div>
                      <div><dt>Категория</dt><dd>{c.category ?? '—'}</dd></div>
                    </dl>
                  ) : (
                  <dl className="board-kpi">
                    <div><dt>АКБ</dt><dd>{c.akb}{c.akbDelta !== null && c.akbDelta !== 0 && (
                      <span className={`delta ${c.akbDelta > 0 ? 'up' : 'down'}`}>{c.akbDelta > 0 ? '▲ +' : '▼ −'}{Math.abs(c.akbDelta).toLocaleString('ru-RU')}%</span>
                    )}</dd></div>
                    <div><dt>В точку</dt><dd>{c.avg}</dd></div>
                    {c.coverage !== null && <div><dt>Покрытие</dt><dd>{c.coverage.toLocaleString('ru-RU')}%</dd></div>}
                  </dl>
                  )}
                  {c.nextAction ? (
                    <div className={`board-next ${c.nextLate ? 'late' : c.nextToday ? 'today' : ''}`}>
                      <span>→ {c.nextAction}</span>
                      {c.nextDate && <span className="when">{c.nextLate ? 'просрочено ' : c.nextToday ? 'сегодня ' : ''}{c.nextDate}</span>}
                    </div>
                  ) : <div className="board-next empty">Следующий шаг не назначен</div>}
                  {c.signals.length > 0 && (
                    <div className="signals">{c.signals.map((s) => <span key={s.text} className={`badge ${s.tone}`}>{s.text}</span>)}</div>
                  )}
                  <label className="board-move small muted">
                    Этап
                    <select value={stageOf(c)} onChange={(e) => move(c.id, e.target.value)}>
                      {columns.filter((o) => o.candidate === c.candidate).map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                      {c.candidate && <option value="declined">Отказ</option>}
                    </select>
                  </label>
                </article>
              ))}
              {list.length === 0 && <div className="board-empty small muted">Перетащите карточку сюда</div>}
            </section>
          );
        })}
      </div>
      {/* Доска выше экрана, и её собственная полоса была бы в самом низу страницы — эта всегда на виду. */}
      <div className="board-scroll" ref={bar} hidden={!scrollWidth} aria-hidden tabIndex={-1} onScroll={() => sync(bar.current, board.current)}>
        <div style={{ width: scrollWidth, height: 1 }} />
      </div>
    </div>
  );
}
