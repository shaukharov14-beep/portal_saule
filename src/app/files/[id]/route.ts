import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { currentUser } from '@/lib/auth';
import { db } from '@/lib/db';

const UUID = /^[0-9a-f-]{36}$/i;
const INLINE = new Set(['application/pdf', 'image/jpeg', 'image/png']);

/** Выдача файла: менеджеру — любой файл арендатора, контрагенту — только файлы своих документов, раздела «Файлы» и своих заказов. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await currentUser();
  if (!user) return new Response('Нужно войти', { status: 401 });
  if (!UUID.test(id)) return new Response('Не найдено', { status: 404 });

  const sql = db();
  const [f] = await sql`
    select f.name, f.mime, f.storage_path, f.data from files f
    where f.id = ${id} and f.tenant_id = ${user.tenant_id}
      ${user.role === 'client'
        ? sql`and (exists (select 1 from documents d where d.file_id = f.id and d.deleted = false
                               and d.counterparty_id = ${user.counterparty_id})
                   or exists (select 1 from counterparty_files cf where cf.file_id = f.id and cf.deleted_at is null
                               and cf.counterparty_id = ${user.counterparty_id})
                   or exists (select 1 from order_files ofl join orders o on o.id = ofl.order_id
                               where ofl.file_id = f.id and ofl.deleted_at is null
                                 and o.counterparty_id = ${user.counterparty_id}))`
        : sql``}`;
  if (!f) return new Response('Не найдено', { status: 404 });

  let bytes: Buffer;
  if (f.data) bytes = Buffer.from(f.data);
  else {
    const root = process.env.FILES_DIR;
    if (!root) return new Response('Файл недоступен на этом сервере', { status: 404 });
    const abs = path.resolve(root, f.storage_path);
    if (!abs.startsWith(path.resolve(root) + path.sep)) return new Response('Не найдено', { status: 404 });
    bytes = await readFile(abs);
  }
  return new Response(new Uint8Array(bytes), {
    headers: {
      'content-type': f.mime,
      // PDF и картинки открываются в браузере, Word/Excel — скачиваются.
      'content-disposition': `${INLINE.has(f.mime) ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      'cache-control': 'private, max-age=300',
      'x-content-type-options': 'nosniff',
    },
  });
}
