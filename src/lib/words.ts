// Сумма прописью по-русски — для ТТН («Всего отпущено на сумму …»).
// Деньги приходят строкой numeric ("11855200.00"), считаются в BigInt, без float.

type Forms = [string, string, string]; // 1, 2–4, 5+
const CURRENCY: Record<string, { major: Forms; minor: Forms; fem: boolean }> = {
  KZT: { major: ['тенге', 'тенге', 'тенге'], minor: ['тиын', 'тиына', 'тиын'], fem: false },
  USD: { major: ['доллар США', 'доллара США', 'долларов США'], minor: ['цент', 'цента', 'центов'], fem: false },
  RUB: { major: ['рубль', 'рубля', 'рублей'], minor: ['копейка', 'копейки', 'копеек'], fem: false },
  CNY: { major: ['юань', 'юаня', 'юаней'], minor: ['фэнь', 'фэня', 'фэней'], fem: false },
};

const ONES_M = ['', 'один', 'два', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять'];
const ONES_F = ['', 'одна', 'две', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять'];
const TEENS = ['десять', 'одиннадцать', 'двенадцать', 'тринадцать', 'четырнадцать', 'пятнадцать', 'шестнадцать', 'семнадцать', 'восемнадцать', 'девятнадцать'];
const TENS = ['', '', 'двадцать', 'тридцать', 'сорок', 'пятьдесят', 'шестьдесят', 'семьдесят', 'восемьдесят', 'девяносто'];
const HUNDREDS = ['', 'сто', 'двести', 'триста', 'четыреста', 'пятьсот', 'шестьсот', 'семьсот', 'восемьсот', 'девятьсот'];
const SCALES: { forms: Forms; fem: boolean }[] = [
  { forms: ['', '', ''], fem: false },
  { forms: ['тысяча', 'тысячи', 'тысяч'], fem: true },
  { forms: ['миллион', 'миллиона', 'миллионов'], fem: false },
  { forms: ['миллиард', 'миллиарда', 'миллиардов'], fem: false },
  { forms: ['триллион', 'триллиона', 'триллионов'], fem: false },
];

export function plural(n: bigint | number, f: Forms): string {
  const x = Number(BigInt(n) % 100n);
  if (x >= 11 && x <= 14) return f[2];
  const y = x % 10;
  if (y === 1) return f[0];
  if (y >= 2 && y <= 4) return f[1];
  return f[2];
}

function triad(n: number, fem: boolean): string[] {
  const out: string[] = [];
  if (n >= 100) out.push(HUNDREDS[Math.floor(n / 100)]);
  const t = n % 100;
  if (t >= 10 && t < 20) out.push(TEENS[t - 10]);
  else {
    if (t >= 20) out.push(TENS[Math.floor(t / 10)]);
    if (t % 10) out.push((fem ? ONES_F : ONES_M)[t % 10]);
  }
  return out;
}

/** Целое число прописью: 1215 → «одна тысяча двести пятнадцать». */
export function intInWords(n: bigint, fem = false): string {
  if (n === 0n) return 'ноль';
  const parts: string[] = [];
  let scale = 0;
  let rest = n < 0n ? -n : n;
  while (rest > 0n && scale < SCALES.length) {
    const t = Number(rest % 1000n);
    if (t) {
      const s = SCALES[scale];
      const words = triad(t, scale === 0 ? fem : s.fem);
      if (scale > 0) words.push(plural(t, s.forms));
      parts.unshift(words.join(' '));
    }
    rest /= 1000n;
    scale++;
  }
  return parts.join(' ');
}

/** «Одиннадцать миллионов восемьсот пятьдесят пять тысяч двести тенге 00 тиын». */
export function amountInWords(amount: string | number, currency: string): string {
  const s = String(amount).trim();
  const [int, frac = ''] = s.replace(/^-/, '').split('.');
  const major = BigInt(int || '0');
  const minor = Number((frac + '00').slice(0, 2));
  const c = CURRENCY[currency] ?? { major: [currency, currency, currency] as Forms, minor: ['', '', ''] as Forms, fem: false };
  const words = intInWords(major, c.fem);
  const head = words.charAt(0).toUpperCase() + words.slice(1);
  const tail = c.minor[0] ? ` ${String(minor).padStart(2, '0')} ${plural(minor, c.minor)}` : '';
  return `${head} ${plural(major, c.major)}${tail}`;
}

/** Название валюты в падеже под сумму: «13 490,20 долларов США», «1 215 тенге». */
export function currencyWord(amount: string | number, currency: string): string {
  const c = CURRENCY[currency];
  if (!c) return currency;
  const int = String(amount).trim().replace(/^-/, '').split('.')[0] || '0';
  return plural(BigInt(int), c.major);
}

export const CURRENCY_TITLE: Record<string, string> = { USD: 'доллар США', KZT: 'казахстанский тенге', RUB: 'российский рубль', CNY: 'китайский юань' };
