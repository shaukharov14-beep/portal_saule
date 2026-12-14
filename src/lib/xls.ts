// Чтение старого формата Excel .xls (BIFF8 внутри составного документа OLE2) без сторонних библиотек.
// Нужен для отчётов 1С: «Сохранить как» в 1С по умолчанию даёт .xls.
// Читаются первый лист, текст, числа и уровни группировки строк (outline) — по ним видна иерархия отчёта.
import type { Cell, Grid } from './tabular';

export class XlsError extends Error {}

const FREE = 0xffffffff, END = 0xfffffffe;

/** Поток Workbook из составного документа OLE2 (CFB). */
function workbookStream(buf: Buffer): Buffer {
  if (buf.length < 512 || buf.readUInt32LE(0) !== 0xe011cfd0 || buf.readUInt32LE(4) !== 0xe11ab1a1) throw new XlsError('Это не файл .xls');
  const secSize = 1 << buf.readUInt16LE(0x1e);
  const miniSize = 1 << buf.readUInt16LE(0x20);
  const nFat = buf.readUInt32LE(0x2c);
  const dirStart = buf.readUInt32LE(0x30);
  const miniCutoff = buf.readUInt32LE(0x38);
  const miniFatStart = buf.readUInt32LE(0x3c);
  let difat = buf.readUInt32LE(0x44);
  const off = (s: number) => (s + 1) * secSize;

  // Номера секторов таблицы FAT: 109 в заголовке, остальные — в цепочке DIFAT.
  const fatSecs: number[] = [];
  for (let i = 0; i < 109 && fatSecs.length < nFat; i++) fatSecs.push(buf.readUInt32LE(0x4c + i * 4));
  for (let guard = 0; difat !== END && difat !== FREE && fatSecs.length < nFat && guard < 10000; guard++) {
    const per = secSize / 4 - 1;
    for (let i = 0; i < per && fatSecs.length < nFat; i++) fatSecs.push(buf.readUInt32LE(off(difat) + i * 4));
    difat = buf.readUInt32LE(off(difat) + per * 4);
  }
  const fat: number[] = [];
  for (const s of fatSecs) for (let i = 0; i < secSize / 4; i++) fat.push(buf.readUInt32LE(off(s) + i * 4));

  const chain = (start: number, table: number[]) => {
    const out: number[] = [];
    for (let s = start; s !== END && s !== FREE && s < table.length && out.length <= table.length; s = table[s]) out.push(s);
    return out;
  };
  const read = (start: number) => Buffer.concat(chain(start, fat).map((s) => buf.subarray(off(s), off(s) + secSize)));

  const dir = read(dirStart);
  let root: { start: number } | null = null;
  let wb: { start: number; size: number } | null = null;
  for (let p = 0; p + 128 <= dir.length; p += 128) {
    const nameLen = dir.readUInt16LE(p + 0x40);
    const name = dir.subarray(p, p + Math.max(0, nameLen - 2)).toString('utf16le');
    const type = dir[p + 0x42];
    const start = dir.readUInt32LE(p + 0x74);
    const size = dir.readUInt32LE(p + 0x78);
    if (type === 5) root = { start };
    if (type === 2 && (name === 'Workbook' || name === 'Book')) wb = { start, size };
  }
  if (!wb) throw new XlsError('В файле .xls нет книги Excel');
  if (wb.size >= miniCutoff) return read(wb.start).subarray(0, wb.size);
  // Маленькие потоки лежат в мини-потоке корневого элемента.
  if (!root) throw new XlsError('Файл .xls повреждён');
  const miniStream = read(root.start);
  const miniFat: number[] = [];
  const mf = read(miniFatStart);
  for (let i = 0; i + 4 <= mf.length; i += 4) miniFat.push(mf.readUInt32LE(i));
  return Buffer.concat(chain(wb.start, miniFat).map((s) => miniStream.subarray(s * miniSize, (s + 1) * miniSize))).subarray(0, wb.size);
}

type Rec = { type: number; data: Buffer; pos: number };
function* records(s: Buffer, from = 0): Generator<Rec> {
  for (let p = from; p + 4 <= s.length;) {
    const type = s.readUInt16LE(p), len = s.readUInt16LE(p + 2);
    yield { type, data: s.subarray(p + 4, p + 4 + len), pos: p };
    p += 4 + len;
  }
}

/** Таблица общих строк (SST): строки могут переходить через записи CONTINUE. */
function readSst(parts: Buffer[]): string[] {
  let seg = 0, pos = 0;
  const out: string[] = [];
  const need = () => { while (seg < parts.length && pos >= parts[seg].length) { seg++; pos = 0; } };
  const u8 = () => { need(); return parts[seg][pos++]; };
  const u16 = () => u8() | (u8() << 8);
  const u32 = () => (u16() | (u16() << 16)) >>> 0;
  const skip = (n: number) => { while (n > 0) { need(); if (seg >= parts.length) return; const k = Math.min(n, parts[seg].length - pos); pos += k; n -= k; } };
  const chars = (cch: number, high: boolean) => {
    let s = '';
    while (cch > 0) {
      if (seg < parts.length && pos >= parts[seg].length) {
        // На границе CONTINUE заново идёт байт флагов: строка может сменить кодировку.
        seg++; pos = 0;
        if (seg >= parts.length) break;
        high = (parts[seg][pos++] & 1) === 1;
      }
      if (seg >= parts.length) break;
      const p = parts[seg];
      const avail = high ? Math.floor((p.length - pos) / 2) : p.length - pos;
      const k = Math.min(cch, avail);
      s += high ? p.subarray(pos, pos + k * 2).toString('utf16le') : p.subarray(pos, pos + k).toString('latin1');
      pos += high ? k * 2 : k;
      cch -= k;
    }
    return s;
  };
  if (!parts.length) return out;
  skip(4); // всего строк
  const unique = u32();
  for (let i = 0; i < unique; i++) {
    need();
    if (seg >= parts.length) break;
    const cch = u16();
    const flags = u8();
    const runs = flags & 8 ? u16() : 0;
    const ext = flags & 4 ? u32() : 0;
    out.push(chars(cch, (flags & 1) === 1));
    skip(runs * 4 + ext);
  }
  return out;
}

function rk(v: number): number {
  let x: number;
  if (v & 2) x = v >> 2;
  else {
    const b = Buffer.alloc(8);
    b.writeUInt32LE((v & 0xfffffffc) >>> 0, 4);
    x = b.readDoubleLE(0);
  }
  return v & 1 ? x / 100 : x;
}

function str(d: Buffer, p: number): string {
  const cch = d.readUInt16LE(p);
  const high = (d[p + 2] & 1) === 1;
  return high ? d.subarray(p + 3, p + 3 + cch * 2).toString('utf16le') : d.subarray(p + 3, p + 3 + cch).toString('latin1');
}

/** Первый лист .xls: ячейки и уровень группировки каждой строки (0 — без группировки). */
export function readXls(buf: Buffer): { grid: Grid; levels: number[] } {
  const s = workbookStream(buf);
  let sstParts: Buffer[] = [];
  let collectingSst = false;
  let firstSheet = -1;
  for (const r of records(s)) {
    if (r.type === 0x00fc) { sstParts = [r.data]; collectingSst = true; continue; }
    if (r.type === 0x003c && collectingSst) { sstParts.push(r.data); continue; }
    collectingSst = false;
    if (r.type === 0x0085 && firstSheet < 0) {
      // BOUNDSHEET: смещение BOF листа; тип листа 0 — рабочий лист.
      if (r.data[5] === 0) firstSheet = r.data.readUInt32LE(0);
    }
    if (r.type === 0x000a) break; // конец глобальной части книги
  }
  if (firstSheet < 0) throw new XlsError('В файле .xls нет листов');
  const sst = readSst(sstParts);
  if (s.readUInt16LE(firstSheet) !== 0x0809) throw new XlsError('Файл .xls повреждён');
  if (s.readUInt16LE(firstSheet + 4) !== 0x0600) throw new XlsError('Слишком старая версия .xls: сохраните файл как .xlsx');

  const grid: Grid = [];
  const levels: number[] = [];
  const set = (row: number, col: number, v: Cell) => {
    if (row > 200000 || col > 1000) return;
    while (grid.length <= row) grid.push([]);
    const r = grid[row];
    while (r.length < col) r.push(null);
    r[col] = typeof v === 'string' && v.trim() === '' ? null : v;
  };
  let pendingFormula: [number, number] | null = null;
  let first = true;
  for (const r of records(s, firstSheet)) {
    const d = r.data;
    if (first) { first = false; continue; } // BOF листа
    switch (r.type) {
      case 0x000a: return finish(grid, levels);
      case 0x0208: levels[d.readUInt16LE(0)] = d.readUInt16LE(12) & 7; break; // ROW
      case 0x00fd: set(d.readUInt16LE(0), d.readUInt16LE(2), sst[d.readUInt32LE(6)] ?? null); break; // LABELSST
      case 0x0203: set(d.readUInt16LE(0), d.readUInt16LE(2), d.readDoubleLE(6)); break; // NUMBER
      case 0x027e: set(d.readUInt16LE(0), d.readUInt16LE(2), rk(d.readInt32LE(6))); break; // RK
      case 0x00bd: { // MULRK
        const row = d.readUInt16LE(0);
        let col = d.readUInt16LE(2);
        for (let p = 4; p + 6 <= d.length - 2; p += 6) set(row, col++, rk(d.readInt32LE(p + 2)));
        break;
      }
      case 0x0204: set(d.readUInt16LE(0), d.readUInt16LE(2), str(d, 6)); break; // LABEL
      case 0x0006: { // FORMULA: берём сохранённый результат
        const row = d.readUInt16LE(0), col = d.readUInt16LE(2);
        if (d.readUInt16LE(12) !== 0xffff) set(row, col, d.readDoubleLE(6));
        else if (d[6] === 0) pendingFormula = [row, col];
        break;
      }
      case 0x0207: if (pendingFormula) { set(pendingFormula[0], pendingFormula[1], str(d, 0)); pendingFormula = null; } break; // STRING
    }
  }
  return finish(grid, levels);
}

function finish(grid: Grid, levels: number[]) {
  const out = Array.from({ length: grid.length }, (_, i) => levels[i] ?? 0);
  return { grid: grid.map((r) => r ?? []), levels: out };
}
