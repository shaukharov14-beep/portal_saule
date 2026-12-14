// Расчёт цены канала — без зависимостей от сервера: используется и на странице, и в редакторе канала в браузере.

/**
 * Статья канала.
 * markup — надбавка к базовой цене (+% к БЦЗ): доставка, отсрочка — то, что завод добавляет к своей цене.
 * share — закладывается в цену: % от будущей цены канала, который уйдёт покупателю или на расходы
 *         (условия сети, логистика сети, скидка дистрибьютору, KPI). invoice — скидка прямо в накладной.
 */
export type ChannelItem = { name: string; pct: number; kind: 'markup' | 'share'; invoice?: boolean };
export type ChannelSums = { markup: number; share: number; invoice: number };

export function channelSums(items: ChannelItem[]): ChannelSums {
  const s = { markup: 0, share: 0, invoice: 0 };
  for (const i of items) {
    if (i.kind === 'markup') s.markup += i.pct;
    else { s.share += i.pct; if (i.invoice) s.invoice += i.pct; }
  }
  return s;
}

export function roundTo(v: number, step: number): number {
  if (!(step > 0)) return Math.round(v * 100) / 100;
  const r = Math.round(v / step + 1e-9) * step;
  return Math.round(r * 100) / 100;
}

export type ChannelPrice = {
  net: number;        // сколько остаётся заводу после всех заложенных расходов: БЦЗ × (1 + надбавки)
  list: number;       // цена в прайс-листе канала: net ÷ (1 − заложенные %)
  invoice: number | null; // цена в накладной: прайс × (1 − скидки в накладной); null — скидки в накладной нет
};

/** Цена канала. Заложенные % считаются от будущей цены (обратный счёт), а не наценкой сверху. */
export function channelPrice(base: number, items: ChannelItem[], step = 0.01): ChannelPrice {
  const s = channelSums(items);
  const net = base * (1 + s.markup / 100);
  const list = roundTo(net / (1 - s.share / 100), step);
  const invoice = s.invoice > 0 ? roundTo(list * (1 - s.invoice / 100), step) : null;
  return { net: Math.round(net * 100) / 100, list, invoice };
}

export function parseItems(raw: unknown): ChannelItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((x) => {
    if (!x || typeof x !== 'object') return [];
    const o = x as Record<string, unknown>;
    const pct = Number(o.pct);
    if (!Number.isFinite(pct)) return [];
    return [{ name: String(o.name ?? ''), pct, kind: o.kind === 'markup' ? 'markup' : 'share', invoice: o.kind !== 'markup' && o.invoice === true } as ChannelItem];
  });
}
