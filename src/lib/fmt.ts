// Форматирование чисел аналитики (только для показа: расчёты денег по заказам — в money.ts).

const nf = (d: number) => new Intl.NumberFormat('ru-RU', { minimumFractionDigits: d, maximumFractionDigits: d });

export const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
export const MONTHS_FULL = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];

export function num(v: number | null | undefined, digits = 0): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return nf(digits).format(v).replace('-', '−');
}

/** Килограммы → тонны: «12,3 т». */
export function tons(kg: number | null | undefined, digits = 1): string {
  if (kg === null || kg === undefined) return '—';
  return `${num(kg / 1000, digits)} т`;
}

/** Тенге коротко: «12,3 млн ₸», «850 тыс ₸». */
export function kzt(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a >= 1e9) return `${num(v / 1e9, 2)} млрд ₸`;
  if (a >= 1e6) return `${num(v / 1e6, 1)} млн ₸`;
  if (a >= 1e3) return `${num(v / 1e3, 0)} тыс ₸`;
  return `${num(v, 0)} ₸`;
}

export function pct(v: number | null | undefined, digits = 0): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return `${num(v * 100, digits)}%`;
}

/** Со знаком: «+12%», «−3%». */
export function pctSigned(v: number | null | undefined, digits = 0): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const s = num(Math.abs(v) * 100, digits);
  return `${v > 0 ? '+' : v < 0 ? '−' : ''}${s}%`;
}

/**
 * Класс цвета: хорошо / так себе / плохо. Сравнивается значение, округлённое так же,
 * как оно показано (digits — знаков после запятой в процентах), чтобы «80%» не было красным при пороге 80%.
 */
export function tone(v: number | null | undefined, good: number, warn: number, digits = 0): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '';
  const k = 10 ** digits;
  const r = Math.round(v * 100 * k) / k / 100;
  return r >= good ? 'tone-ok' : r >= warn ? 'tone-warn' : 'tone-bad';
}
