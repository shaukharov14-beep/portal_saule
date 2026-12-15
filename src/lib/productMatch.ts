// Сопоставление названий прайс-листа с номенклатурой 1С (как в «Отчёте о реализации товаров»).
// В 1С названия с префиксом «П-КФС», другим порядком слов, «405гр» вместо «405 г» — точное сравнение их не находит.

const UNIT: Record<string, string> = { гр: 'г', грамм: 'г', граммов: 'г', г: 'г', кг: 'кг', шт: 'шт', штук: 'шт', уп: 'уп', кор: 'кор' };
const STOP = new Set(['п', 'кфс', 'тм', 'ооо', 'тоо', 'кф', 'и', 'в', 'с', 'на', 'по', 'х', 'x']);

/** Слова названия: без регистра, кавычек, префикса «П-КФС», числа отдельно от единиц («405гр» → «405», «г»). */
export function nameTokens(name: string): string[] {
  const s = name
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/^\s*не\s+использовать\s+/, '')
    .replace(/(\d),(\d)/g, '$1.$2')
    .replace(/(\d)([а-яa-z])/g, '$1 $2')
    .replace(/([а-яa-z])(\d)/g, '$1 $2');
  return s
    .split(/[^0-9a-zа-я.]+/)
    .map((t) => t.replace(/^\.+|\.+$/g, ''))
    .filter((t) => t && !STOP.has(t))
    .map((t) => UNIT[t] ?? t);
}

/** Ключ для сравнения без учёта порядка слов. */
export const matchKey = (name: string) => [...new Set(nameTokens(name))].sort().join(' ');

/** Похожесть 0…1: доля общих слов; если числа (вес, штуки) расходятся — 0. */
export function similarity(a: string, b: string): number {
  const ta = new Set(nameTokens(a)), tb = new Set(nameTokens(b));
  if (!ta.size || !tb.size) return 0;
  const nums = (t: Set<string>) => [...t].filter((x) => /^\d/.test(x)).sort().join(' ');
  if (nums(ta) !== nums(tb)) return 0;
  let common = 0;
  for (const t of ta) if (tb.has(t)) common++;
  return common / (ta.size + tb.size - common);
}

export type Candidate = { id: string; name: string };

/**
 * Лучший товар для названия: точный ключ, иначе самый похожий (≥ 0,6 и заметно лучше второго).
 * null — уверенного совпадения нет, выбирает человек.
 */
export function bestMatch(name: string, candidates: Candidate[]): Candidate | null {
  const key = matchKey(name);
  const exact = candidates.filter((c) => matchKey(c.name) === key);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;
  const ranked = rank(name, candidates);
  const [first, second] = ranked;
  if (!first || first.score < 0.6) return null;
  if (second && first.score - second.score < 0.15) return null;
  return first.c;
}

/** Кандидаты по убыванию похожести (для подсказки в выпадающем списке). */
export function rank(name: string, candidates: Candidate[]) {
  return candidates
    .map((c) => ({ c, score: similarity(name, c.name) }))
    .filter((x) => x.score > 0)
    .sort((x, y) => y.score - x.score);
}
