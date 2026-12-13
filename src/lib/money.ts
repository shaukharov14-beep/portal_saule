// Деньги считаются в целых тиынах/центах (BigInt): без float, как в базе (numeric).

/** "1234.5" → 123450n (сотые). Лишние знаки округляются половиной вверх. */
export function toCents(v: string | number | null | undefined): bigint {
  if (v === null || v === undefined || v === '') return 0n;
  const s = String(v).trim();
  const neg = s.startsWith('-');
  const [int, frac = ''] = s.replace(/^[-+]/, '').split('.');
  const f = (frac + '000').slice(0, 3);
  let cents = BigInt(int || '0') * 100n + BigInt(f.slice(0, 2));
  if (Number(f[2]) >= 5) cents += 1n;
  return neg ? -cents : cents;
}

/** 123450n → "1234.50" (для записи в numeric). */
export function centsToString(c: bigint): string {
  const neg = c < 0n;
  const a = neg ? -c : c;
  return `${neg ? '-' : ''}${a / 100n}.${(a % 100n).toString().padStart(2, '0')}`;
}

/** Количество "12.5" → тысячные (12500n). */
export function toMilli(v: string | number): bigint {
  const s = String(v).trim();
  const [int, frac = ''] = s.split('.');
  return BigInt(int || '0') * 1000n + BigInt((frac + '000').slice(0, 3));
}

function roundDiv(n: bigint, d: bigint): bigint {
  const q = n / d;
  const r = n % d;
  return r * 2n >= d ? q + 1n : q;
}

/** Цена со скидкой: base × (1 − pct/100), округление до сотых. */
export function applyDiscount(baseCents: bigint, pct: string | number): bigint {
  const bp = toCents(pct); // проценты в сотых долях: 5.25% → 525
  return roundDiv(baseCents * (10000n - bp), 10000n);
}

/** Сумма строки: цена × количество, округление до сотых. */
export function lineAmount(priceCents: bigint, qty: string | number): bigint {
  return roundDiv(priceCents * toMilli(qty), 1000n);
}

const SYMBOL: Record<string, string> = { KZT: '₸', USD: '$', RUB: '₽', CNY: '¥' };

export function fmtMoney(v: string | number | bigint | null | undefined, currency?: string): string {
  if (v === null || v === undefined) return '—';
  const s = typeof v === 'bigint' ? centsToString(v) : String(v);
  const c = toCents(s);
  const neg = c < 0n;
  const a = neg ? -c : c;
  const int = (a / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const out = `${neg ? '−' : ''}${int},${(a % 100n).toString().padStart(2, '0')}`;
  return currency ? `${out} ${SYMBOL[currency] ?? currency}` : out;
}

export function fmtQty(v: string | number): string {
  const n = Number(v);
  return Number.isInteger(n) ? n.toLocaleString('ru-RU') : n.toLocaleString('ru-RU', { maximumFractionDigits: 3 });
}

export function fmtDate(d: Date | string | null | undefined): string {
  if (!d) return '—';
  const iso = typeof d === 'string' ? d : d.toISOString();
  const [y, m, day] = iso.slice(0, 10).split('-');
  return `${day}.${m}.${y}`;
}

export function fmtDateTime(d: Date | string | null | undefined): string {
  if (!d) return '—';
  const date = typeof d === 'string' ? new Date(d) : d;
  return date.toLocaleString('ru-RU', {
    timeZone: 'Asia/Almaty', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

/** Сегодняшняя дата по Казахстану (YYYY-MM-DD): по ней определяются цены и скидки заказа. */
export function todayKz(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty' }).format(new Date());
}

/** Сумма без копеек (округление до целых) — для показателей и сводок, не для документов. */
export function fmtMoneyRound(v: string | number | bigint | null | undefined, currency?: string): string {
  if (v === null || v === undefined) return '—';
  const c = typeof v === 'bigint' ? v : toCents(String(v));
  const neg = c < 0n;
  const a = neg ? -c : c;
  const whole = a / 100n + (a % 100n >= 50n ? 1n : 0n);
  const out = `${neg && whole > 0n ? '−' : ''}${whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ')}`;
  return currency ? `${out} ${SYMBOL[currency] ?? currency}` : out;
}

export const fmtInt = (n: number | null | undefined) => (n === null || n === undefined ? '—' : n.toLocaleString('ru-RU'));

/** Дата YYYY-MM-DD плюс n дней (календарных). */
export function plusDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
