// Упаковка товара и итоги заказа в кг, м³, коробках и паллетах.
// Количество в базе всегда в единице номенклатуры (шт, кг…); коробка и паллета — только способ ввода и показа.
// Вес и объём — справочные показатели (float допустим), деньги здесь не считаются.

export type Pack = {
  unit: string;
  pack_qty: string | number | null;          // единиц в коробке
  boxes_per_pallet: string | number | null;  // коробок на паллете
  weight_gross: string | number | null;      // кг на единицу
  weight_net: string | number | null;
  box_volume_m3: string | number | null;     // м³ на коробку
};

export type InputUnit = 'unit' | 'box' | 'pallet';

const num = (v: string | number | null | undefined) => (v === null || v === undefined || v === '' ? null : Number(v));

/** Сколько единиц номенклатуры в одной коробке / паллете; null — упаковка не заполнена. */
export function unitsPer(p: Pack, u: InputUnit): number | null {
  if (u === 'unit') return 1;
  const box = num(p.pack_qty);
  if (!box || box <= 0) return null;
  if (u === 'box') return box;
  const pal = num(p.boxes_per_pallet);
  return pal && pal > 0 ? box * pal : null;
}

export function unitOptions(p: Pack): { value: InputUnit; label: string }[] {
  const out: { value: InputUnit; label: string }[] = [{ value: 'unit', label: p.unit }];
  if (unitsPer(p, 'box')) out.push({ value: 'box', label: 'кор.' });
  if (unitsPer(p, 'pallet')) out.push({ value: 'pallet', label: 'пал.' });
  return out;
}

/** Вес единицы: брутто, если есть, иначе нетто; для весового товара (кг) — 1. */
export function unitWeight(p: Pack): number | null {
  const g = num(p.weight_gross) ?? num(p.weight_net);
  if (g !== null && g > 0) return g;
  return /^кг$/i.test(p.unit.trim()) ? 1 : null;
}

export type Totals = {
  kg: number;
  m3: number;
  boxes: number;      // коробок (дробная часть — неполная коробка)
  pallets: number;
  noWeight: number;   // позиций без веса
  noVolume: number;   // позиций без объёма
  noPallet: number;   // позиций без данных о паллете
};

export function totalsOf(lines: { qty: string | number; pack: Pack }[]): Totals {
  const t: Totals = { kg: 0, m3: 0, boxes: 0, pallets: 0, noWeight: 0, noVolume: 0, noPallet: 0 };
  for (const { qty, pack } of lines) {
    const q = Number(qty);
    const w = unitWeight(pack);
    if (w === null) t.noWeight++; else t.kg += q * w;
    const box = unitsPer(pack, 'box');
    const vol = num(pack.box_volume_m3);
    if (box) t.boxes += q / box;
    if (box && vol) t.m3 += (q / box) * vol; else t.noVolume++;
    const pal = unitsPer(pack, 'pallet');
    if (pal) t.pallets += q / pal; else t.noPallet++;
  }
  return t;
}

const r = (n: number, d: number) => n.toLocaleString('ru-RU', { maximumFractionDigits: d, minimumFractionDigits: 0 });
export const fmtKg = (n: number) => (n >= 1000 ? `${r(n / 1000, 2)} т` : `${r(n, 1)} кг`);
export const fmtM3 = (n: number) => `${r(n, 2)} м³`;

/** «12 кор. + 4 шт» — разбивка количества по коробкам, если вложение известно. */
export function boxesLabel(qty: string | number, p: Pack): string | null {
  const box = unitsPer(p, 'box');
  if (!box) return null;
  const q = Number(qty);
  const full = Math.floor(q / box + 1e-9);
  const rest = Math.round((q - full * box) * 1000) / 1000;
  if (full === 0) return null;
  const pal = unitsPer(p, 'pallet');
  const palPart = pal && q >= pal ? ` (${r(q / pal, 2)} пал.)` : '';
  return `${full} кор.${rest > 0 ? ` + ${r(rest, 3)} ${p.unit}` : ''}${palPart}`;
}

/** Количество в единицах, кратное коробке (вверх). Без вложения — до целого. */
export function roundUpToBox(qty: number, p: Pack): number {
  if (qty <= 0) return 0;
  const box = unitsPer(p, 'box');
  if (box) return Math.ceil(qty / box - 1e-9) * box;
  return Math.ceil(qty - 1e-9);
}

/** До ближайшей коробки (половина вверх), не меньше одной коробки. */
export function roundToBox(qty: number, p: Pack): number {
  if (qty <= 0) return 0;
  const box = unitsPer(p, 'box');
  if (box) return Math.max(1, Math.round(qty / box)) * box;
  return Math.max(1, Math.round(qty));
}
