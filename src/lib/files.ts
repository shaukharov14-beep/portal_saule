import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Tx } from './db';

const MAX_FILE_BYTES = 3 * 1024 * 1024;

export class FileError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

/**
 * Сохраняет PDF, пришедший из 1С в base64, и возвращает id записи в files.
 * На сервере файл кладётся на диск в FILES_DIR (вне папки приложения, попадает в бэкап),
 * без FILES_DIR — в саму таблицу (локальные тесты).
 */
export async function savePdf(tx: Tx, tenantId: string, name: string, base64: string): Promise<string> {
  const clean = base64.replace(/\s+/g, '');
  const bytes = Buffer.from(clean, 'base64');
  if (bytes.length === 0) throw new FileError('file_empty', `Файл ${name} пустой или не в base64`);
  if (bytes.length > MAX_FILE_BYTES) throw new FileError('file_too_large', `Файл ${name} больше 3 МБ`);
  if (bytes.subarray(0, 4).toString('latin1') !== '%PDF') {
    throw new FileError('file_not_pdf', `Файл ${name} не является PDF`);
  }

  const root = process.env.FILES_DIR;
  if (root) {
    const rel = path.posix.join(tenantId, new Date().toISOString().slice(0, 7), `${crypto.randomUUID()}.pdf`);
    const abs = path.join(root, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, bytes, { flag: 'wx' });
    const [row] = await tx`
      insert into files (tenant_id, name, size_bytes, storage_path)
      values (${tenantId}, ${name}, ${bytes.length}, ${rel})
      returning id`;
    return row.id;
  }

  const [row] = await tx`
    insert into files (tenant_id, name, size_bytes, data)
    values (${tenantId}, ${name}, ${bytes.length}, ${bytes})
    returning id`;
  return row.id;
}

/** Файлы, которые можно загрузить в раздел «Файлы»: расширение → mime и сигнатура начала файла. */
const UPLOAD_TYPES: Record<string, { mime: string; magic: number[] }> = {
  pdf: { mime: 'application/pdf', magic: [0x25, 0x50, 0x44, 0x46] },
  jpg: { mime: 'image/jpeg', magic: [0xff, 0xd8, 0xff] },
  jpeg: { mime: 'image/jpeg', magic: [0xff, 0xd8, 0xff] },
  png: { mime: 'image/png', magic: [0x89, 0x50, 0x4e, 0x47] },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', magic: [0x50, 0x4b, 0x03, 0x04] },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', magic: [0x50, 0x4b, 0x03, 0x04] },
  doc: { mime: 'application/msword', magic: [0xd0, 0xcf, 0x11, 0xe0] },
  xls: { mime: 'application/vnd.ms-excel', magic: [0xd0, 0xcf, 0x11, 0xe0] },
};
export const UPLOAD_ACCEPT = Object.keys(UPLOAD_TYPES).map((e) => `.${e}`).join(',');
/** Предел запроса на Vercel — 4,5 МБ, поэтому файл не больше 4 МБ. */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

/** Сохраняет загруженный пользователем файл (PDF, скан, Word, Excel) и возвращает id в files. */
export async function saveUpload(tx: Tx, tenantId: string, file: File): Promise<string> {
  const name = file.name.replace(/[\\/\u0000-\u001f]/g, '_').slice(-200) || 'file';
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  const type = UPLOAD_TYPES[ext];
  if (!type) throw new FileError('file_type', 'Можно загрузить PDF, JPG, PNG, Word или Excel');
  if (file.size === 0) throw new FileError('file_empty', 'Файл пустой');
  if (file.size > MAX_UPLOAD_BYTES) throw new FileError('file_too_large', 'Файл больше 4 МБ — сожмите скан или разбейте на части');
  const bytes = Buffer.from(await file.arrayBuffer());
  if (!type.magic.every((b, i) => bytes[i] === b)) {
    throw new FileError('file_type', `Файл ${name} повреждён или не соответствует расширению .${ext}`);
  }

  const root = process.env.FILES_DIR;
  if (root) {
    const rel = path.posix.join(tenantId, new Date().toISOString().slice(0, 7), `${crypto.randomUUID()}.${ext}`);
    const abs = path.join(root, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, bytes, { flag: 'wx' });
    const [row] = await tx`
      insert into files (tenant_id, name, mime, size_bytes, storage_path)
      values (${tenantId}, ${name}, ${type.mime}, ${bytes.length}, ${rel})
      returning id`;
    return row.id;
  }
  const [row] = await tx`
    insert into files (tenant_id, name, mime, size_bytes, data)
    values (${tenantId}, ${name}, ${type.mime}, ${bytes.length}, ${bytes})
    returning id`;
  return row.id;
}
