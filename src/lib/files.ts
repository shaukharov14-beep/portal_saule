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
