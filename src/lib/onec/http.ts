import { createHash } from 'node:crypto';
import { z } from 'zod';
import { db, type Sql, type Tx } from '../db';
import { FileError } from '../files';

/** Ошибка обработки одного объекта: попадает в rejected с кодом, остальные объекты пакета не страдают. */
export class ExchangeError extends Error {
  constructor(public code: string, message: string, public status = 422) {
    super(message);
  }
}

export const MAX_BATCH = 1000;

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

export function fail(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Проверяет Bearer-токен 1С и возвращает tenant_id. */
export async function authenticate(req: Request, sql: Sql): Promise<string | Response> {
  const header = req.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match) return fail(401, 'unauthorized', 'Нужен заголовок Authorization: Bearer <токен>');
  const rows = await sql`
    select tenant_id from integration_tokens
    where token_hash = ${hashToken(match[1])} and revoked_at is null`;
  if (rows.length === 0) return fail(401, 'unauthorized', 'Токен не найден или отозван');
  return rows[0].tenant_id as string;
}

export async function logExchange(
  sql: Sql | Tx,
  tenantId: string,
  endpoint: string,
  result: 'ok' | 'error',
  opts: { guid?: string | null; code?: string | null; message?: string | null } = {},
) {
  await sql`
    insert into exchange_log (tenant_id, direction, endpoint, object_guid, result, error_code, message)
    values (${tenantId}, 'in', ${endpoint}, ${opts.guid ?? null}, ${result}, ${opts.code ?? null},
            ${opts.message?.slice(0, 2000) ?? null})`;
}

export function zodMessage(error: z.ZodError): string {
  return error.issues
    .slice(0, 5)
    .map((i) => `${i.path.join('.') || '(объект)'}: ${i.message}`)
    .join('; ');
}

export function toRejection(e: unknown): { code: string; message: string } {
  if (e instanceof ExchangeError || e instanceof FileError) return { code: e.code, message: e.message };
  console.error(e);
  return { code: 'internal_error', message: 'Внутренняя ошибка портала, повторите позже' };
}

const batchBody = z.object({ items: z.array(z.unknown()).min(1).max(MAX_BATCH) });

/**
 * Пакетный приём из 1С: каждый объект проверяется и записывается в своей транзакции.
 * Ответ: accepted — ключи принятых объектов (1С снимает их с регистрации),
 * rejected — ключи с кодом и текстом ошибки (остаются в очереди 1С).
 */
export function batchPost<T>(
  endpoint: string,
  schema: z.ZodType<T>,
  keyOf: (item: T) => string,
  handle: (tx: Tx, tenantId: string, item: T) => Promise<void>,
) {
  return async function POST(req: Request): Promise<Response> {
    const sql = db();
    const auth = await authenticate(req, sql);
    if (auth instanceof Response) return auth;
    const tenantId = auth;

    let raw: unknown;
    try {
      raw = await req.json();
    } catch {
      return fail(400, 'invalid_json', 'Тело запроса не является JSON');
    }
    const body = batchBody.safeParse(raw);
    if (!body.success) {
      return fail(400, 'invalid_batch', `Ожидается {"items": [...]} от 1 до ${MAX_BATCH} объектов`);
    }

    const accepted: string[] = [];
    const rejected: { key: string; code: string; message: string }[] = [];

    for (let i = 0; i < body.data.items.length; i++) {
      const rawItem = body.data.items[i];
      const parsed = schema.safeParse(rawItem);
      if (!parsed.success) {
        const guess = (rawItem as { guid?: unknown })?.guid;
        const key = typeof guess === 'string' ? guess : `#${i}`;
        rejected.push({ key, code: 'validation_error', message: zodMessage(parsed.error) });
        continue;
      }
      const key = keyOf(parsed.data);
      try {
        await sql.begin((tx) => handle(tx, tenantId, parsed.data));
        accepted.push(key);
      } catch (e) {
        rejected.push({ key, ...toRejection(e) });
      }
    }

    for (const r of rejected) {
      await logExchange(sql, tenantId, endpoint, 'error', { guid: r.key, code: r.code, message: r.message });
    }
    if (accepted.length > 0) {
      await logExchange(sql, tenantId, endpoint, 'ok', { message: `принято ${accepted.length}` });
    }

    return json({ accepted, rejected });
  };
}

// ───────── Общие поля ─────────

export const guid = z.string().trim().min(1).max(64);
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'дата в формате YYYY-MM-DD');
export const currency = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'код валюты ISO: KZT, USD, RUB, CNY');
export const money = z.number().finite();
export const optText = z.string().trim().max(500).nullish();
export const pdfBase64 = z.string().min(8).nullish();
