'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useFormStatus } from 'react-dom';

/**
 * Форма каталога: покупатель вводит количество по любым позициям,
 * затем одной кнопкой отправляет всё в корзину.
 * Кнопка «В корзину» появляется в строке, где покупатель сейчас вводит количество;
 * если эта строка ушла с экрана (или экран узкий) — внизу плавающая панель.
 */

type Ctx = { active: string | null; changed: number; slotRef: (el: HTMLElement | null) => void };
const CartCtx = createContext<Ctx>({ active: null, changed: 0, slotRef: () => {} });

const norm = (v: string) => {
  const s = v.replace(/\s/g, '').replace(',', '.');
  const n = Number(s);
  return s === '' || (Number.isFinite(n) && n === 0) ? '' : Number.isFinite(n) ? String(n) : s;
};

function plural(n: number) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return 'позиция';
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'позиции';
  return 'позиций';
}

function SubmitButton({ changed, className = 'btn primary small' }: { changed: number; className?: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className={className} disabled={pending}>
      {pending ? 'Отправка…' : `В корзину${changed > 1 ? ` · ${changed}` : ''}`}
    </button>
  );
}

export function CatalogCartForm({ action, children }: {
  action: (form: FormData) => void | Promise<void>;
  children: React.ReactNode;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [active, setActive] = useState<string | null>(null);
  const [changed, setChanged] = useState(0);
  const [slotVisible, setSlotVisible] = useState(true);
  const [slot, setSlot] = useState<HTMLElement | null>(null);

  const recount = useCallback(() => {
    const inputs = formRef.current?.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-initial]') ?? [];
    let n = 0;
    inputs.forEach((i) => { if (norm(i.value) !== norm(i.dataset.initial ?? '')) n++; });
    setChanged(n);
  }, []);

  // После отправки страница перерисовывается с новыми значениями из корзины.
  useEffect(() => { recount(); });

  useEffect(() => {
    if (!slot) { setSlotVisible(false); return; }
    const io = new IntersectionObserver(([e]) => setSlotVisible(e.isIntersecting), { rootMargin: '-64px 0px -8px 0px' });
    io.observe(slot);
    return () => io.disconnect();
  }, [slot]);

  const onTarget = (e: React.SyntheticEvent) => {
    const el = e.target as HTMLElement;
    if ((el instanceof HTMLInputElement || el instanceof HTMLSelectElement) && el.dataset.pid) setActive(el.dataset.pid);
  };

  return (
    <CartCtx.Provider value={{ active, changed, slotRef: setSlot }}>
      <form ref={formRef} action={action} onFocus={onTarget}
        onInput={(e) => { onTarget(e); recount(); }} onChange={(e) => { onTarget(e); recount(); }}>
        {children}
        {changed > 0 && (
          <div className={`cart-float${slotVisible ? ' only-sm' : ''}`} role="region" aria-label="Отправка в корзину">
            <span>Выбрано {changed} {plural(changed)}</span>
            <button type="button" className="btn small" onClick={() => {
              formRef.current?.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-initial]')
                .forEach((i) => { i.value = i.dataset.initial ?? ''; });
              recount();
            }}>Отменить</button>
            <SubmitButton changed={changed} className="btn primary" />
          </div>
        )}
      </form>
    </CartCtx.Provider>
  );
}

/** Ячейка количества в строке каталога. Единица ввода — шт, коробка или паллета (если упаковка заполнена). */
export function QtyCell({ productId, name, initial, inCart, units = [] }: {
  productId: string; name: string; initial: string; inCart: boolean;
  units?: { value: string; label: string }[];
}) {
  const { active, changed, slotRef } = useContext(CartCtx);
  const isActive = active === productId && changed > 0;
  return (
    <div className="qty-cell">
      {inCart && <span className="badge ok hide-sm" title="Уже в корзине">в корзине</span>}
      <input className="qty" name={`qty_${productId}`} inputMode="decimal" defaultValue={initial}
        data-pid={productId} data-initial={initial} placeholder="0" aria-label={`Количество: ${name}`} />
      {units.length > 1 && (
        <select className="qty-unit" name={`u_${productId}`} defaultValue="unit" data-pid={productId} data-initial="unit"
          aria-label={`Единица: ${name}`}>
          {units.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
        </select>
      )}
      <span className="qty-slot hide-sm" ref={isActive ? slotRef : undefined}>
        {isActive && <SubmitButton changed={changed} />}
      </span>
    </div>
  );
}
