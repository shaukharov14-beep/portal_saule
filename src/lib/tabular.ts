// Чтение загруженных таблиц: CSV (разделитель ; , или табуляция) и Excel .xlsx (первый лист).
// Без сторонних библиотек: .xlsx — это zip с XML внутри.
import { inflateRawSync } from 'node:zlib';
import { readXls, XlsError } from './xls';

export type Cell = string | number | null;
export type Grid = Cell[][];

export class TableError extends Error {}

export const TABLE_ACCEPT = '.xlsx,.csv,.txt';
const MAX_BYTES = 4 * 1024 * 1024;

export async function readTable(file: File): Promise<Grid> {
  return (await readTableSheets(file))[0];
}

/** Все листы книги по порядку (CSV — один лист). Для файлов, где нужная таблица не на первом листе. */
export async function readTableSheets(file: File): Promise<Grid[]> {
  if (file.size === 0) throw new TableError('Файл пустой');
  if (file.size > MAX_BYTES) throw new TableError('Файл больше 4 МБ');
  const buf = Buffer.from(await file.arrayBuffer());
  if (buf[0] === 0x50 && buf[1] === 0x4b) return readXlsx(buf).map((x) => x.grid);
  if (buf[0] === 0xd0 && buf[1] === 0xcf) throw new TableError('Старый формат .xls не поддерживается: сохраните файл как .xlsx или .csv');
  return [parseCsv(decodeText(buf))];
}

export const REPORT_ACCEPT = '.xls,.xlsx';

/**
 * Отчёт с группировками (как «Отчёт о реализации» 1С): ячейки первого листа и уровень группировки
 * каждой строки. Читает .xls и .xlsx.
 */
export async function readGroupedTable(file: File, maxBytes = 4.4 * 1024 * 1024): Promise<{ grid: Grid; levels: number[] }> {
  if (file.size === 0) throw new TableError('Файл пустой');
  if (file.size > maxBytes) throw new TableError(`Файл больше ${Math.floor(maxBytes / 1024 / 1024 * 10) / 10} МБ: выгрузите период частями`);
  const buf = Buffer.from(await file.arrayBuffer());
  if (buf[0] === 0x50 && buf[1] === 0x4b) return readXlsx(buf)[0];
  if (buf[0] === 0xd0 && buf[1] === 0xcf) {
    try { return readXls(buf); } catch (e) {
      if (e instanceof XlsError) throw new TableError(e.message);
      throw new TableError('Не удалось прочитать .xls: сохраните отчёт как .xlsx');
    }
  }
  throw new TableError('Нужен файл Excel (.xls или .xlsx) с группировками строк, как сохраняет 1С');
}

function decodeText(buf: Buffer): string {
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(buf).replace(/^﻿/, '');
  // Excel в Windows сохраняет CSV в cp1251: тогда в UTF-8 появляются символы замены.
  if (!utf8.includes('�')) return utf8;
  return new TextDecoder('windows-1251').decode(buf);
}

export function parseCsv(text: string): Grid {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const sep = [';', '\t', ','].map((s) => [s, firstLine.split(s).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: Grid = [];
  let row: Cell[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cur += '"'; i++; } else q = false;
      } else cur += ch;
    } else if (ch === '"' && cur === '') q = true;
    else if (ch === sep) { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); rows.push(row); row = []; cur = '';
    } else cur += ch;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows.map((r) => r.map((c) => (typeof c === 'string' && c.trim() === '' ? null : c)));
}

// ───────── .xlsx ─────────

function unzip(buf: Buffer): Map<string, Buffer> {
  // Конец центрального каталога ищем с конца файла.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new TableError('Файл .xlsx повреждён');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, Buffer>();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new TableError('Файл .xlsx повреждён');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commentLen;
    if (!/^xl\/(sharedStrings\.xml|workbook\.xml|_rels\/workbook\.xml\.rels|worksheets\/[^/]+\.xml)$/.test(name)) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + csize);
    out.set(name, method === 0 ? Buffer.from(data) : method === 8 ? inflateRawSync(data) : Buffer.alloc(0));
  }
  return out;
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function xmlText(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
    e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e] ?? m);
}
const runs = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => xmlText(m[1])).join('');

function colIndex(ref: string): number {
  let n = 0;
  for (const ch of ref.replace(/\d+$/, '')) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** Листы книги .xlsx (в порядке книги): ячейки и уровень группировки каждой строки. */
function readXlsx(buf: Buffer): { grid: Grid; levels: number[] }[] {
  const files = unzip(buf);
  const shared = [...(files.get('xl/sharedStrings.xml')?.toString('utf8') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => runs(m[1]));

  // Листы в порядке книги; если связи не прочитались — все листы по имени файла.
  const wb = files.get('xl/workbook.xml')?.toString('utf8') ?? '';
  const rels = files.get('xl/_rels/workbook.xml.rels')?.toString('utf8') ?? '';
  const relTags = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]);
  const paths: string[] = [];
  for (const m of wb.matchAll(/<sheet\b[^>]*\br:id="([^"]+)"/g)) {
    const target = relTags.find((r) => r.includes(`Id="${m[1]}"`))?.match(/Target="([^"]+)"/)?.[1];
    if (!target) continue;
    const path = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
    if (files.has(path)) paths.push(path);
  }
  if (!paths.length) paths.push(...[...files.keys()].filter((k) => k.startsWith('xl/worksheets/')).sort());
  if (!paths.length) throw new TableError('В файле .xlsx нет листов');
  return paths.map((p) => readSheet(files.get(p)!.toString('utf8'), shared));
}

function readSheet(xml: string, shared: string[]): { grid: Grid; levels: number[] } {
  const grid: Grid = [];
  const levels: number[] = [];
  for (const rm of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const rIdx = Number(rm[1].match(/\br="(\d+)"/)?.[1] ?? grid.length + 1) - 1;
    levels[rIdx] = Number(rm[1].match(/\boutlineLevel="(\d+)"/)?.[1] ?? 0);
    const row: Cell[] = [];
    for (const cm of rm[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1];
      const ref = attrs.match(/\br="([A-Z]+\d+)"/)?.[1];
      const t = attrs.match(/\bt="(\w+)"/)?.[1];
      const body = cm[2] ?? '';
      const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      let val: Cell = null;
      if (t === 's' && v !== undefined) val = shared[Number(v)] ?? null;
      else if (t === 'inlineStr') val = runs(body);
      else if (t === 'str' || t === 'e') val = v !== undefined ? xmlText(v) : null;
      else if (v !== undefined && v !== '') val = t === 'b' ? v : Number(v);
      const ci = ref ? colIndex(ref) : row.length;
      row[ci] = typeof val === 'string' && val.trim() === '' ? null : val;
    }
    for (let i = 0; i < row.length; i++) if (row[i] === undefined) row[i] = null;
    grid[rIdx] = row;
  }
  for (let i = 0; i < grid.length; i++) if (!grid[i]) grid[i] = [];
  return { grid, levels: Array.from({ length: grid.length }, (_, i) => levels[i] ?? 0) };
}

// ───────── Разбор значений ─────────

/** «1 234,5», «1234.5», 1234.5 → "1234.5" (строка для numeric). null — не число. */
export function toDecimal(c: Cell): string | null {
  if (c === null) return null;
  if (typeof c === 'number') return Number.isFinite(c) ? String(Math.round(c * 1000) / 1000) : null;
  const s = c.replace(/[\s ₸]/g, '').replace(',', '.');
  return /^-?\d+(\.\d+)?$/.test(s) ? s : null;
}

/** Нормализация для сравнения названий: регистр, кавычки, пробелы. */
export function normName(s: string): string {
  return s.toLowerCase().replace(/ё/g, 'е').replace(/[«»"'“”„`]/g, '').replace(/\s+/g, ' ').trim();
}

/** Код для контрагентов и товаров, созданных из отчёта 1С до обмена: по нему обмен узнаёт их по наименованию. */
export const REPORT_GUID_PREFIX = 'report:';
export const reportGuid = (name: string) => REPORT_GUID_PREFIX + normName(name);

/** Ищет строку заголовков среди первых 15 строк: ту, где нашлись все обязательные колонки. */
export function findHeader<C extends Record<string, (h: string) => boolean>>(
  grid: Grid, cols: C, required: (keyof C & string)[], ok: (idx: Partial<Record<keyof C & string, number>>) => boolean = () => true,
) {
  type K = keyof C & string;
  // Необязательные колонки, которых нет в файле, остаются undefined: проверяйте перед использованием.
  for (let r = 0; r < Math.min(grid.length, 15); r++) {
    const idx = {} as Record<K, number>;
    (grid[r] ?? []).forEach((c, i) => {
      if (c === null) return;
      const h = normName(String(c));
      for (const k of Object.keys(cols) as K[]) if (idx[k] === undefined && cols[k](h)) { idx[k] = i; break; }
    });
    if (required.every((k) => idx[k] !== undefined) && ok(idx)) return { row: r, idx };
  }
  return null;
}

const MONTHS = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
/** Номер месяца 1–12 по названию («январь», «Янв.», «май»), иначе null. */
export function monthByName(h: string): number | null {
  const s = normName(h).replace(/[^а-я]/g, '');
  if (s === 'мая') return 5;
  const i = MONTHS.findIndex((m) => s.startsWith(m));
  return i >= 0 ? i + 1 : null;
}

/** Месяц из ячейки: «2025-03», «03.2025», «01.03.2025», дата Excel (число) → "2025-03-01". */
export function toMonth(c: Cell, defaultYear?: number): string | null {
  if (c === null) return null;
  if (typeof c === 'number') {
    if (c > 20000 && c < 80000) {
      const d = new Date(Date.UTC(1899, 11, 30) + Math.round(c) * 86400000);
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
    }
    if (defaultYear && c >= 1 && c <= 12) return `${defaultYear}-${String(c).padStart(2, '0')}-01`;
    return null;
  }
  const s = c.trim();
  let m = s.match(/^(\d{4})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-01`;
  m = s.match(/^(?:\d{1,2}\.)?(\d{1,2})\.(\d{4})$/);
  if (m) return `${m[2]}-${m[1].padStart(2, '0')}-01`;
  const byName = monthByName(s);
  const year = s.match(/\d{4}/)?.[0] ?? (defaultYear ? String(defaultYear) : null);
  if (byName && year) return `${year}-${String(byName).padStart(2, '0')}-01`;
  return null;
}
