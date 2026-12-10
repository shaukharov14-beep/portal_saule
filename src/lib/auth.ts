import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { db } from './db';

export const SESSION_COOKIE = 'portal_session';
const SESSION_DAYS = 30;
const CODE_TTL_MIN = 10;
const CODE_MAX_ATTEMPTS = 5;
const CODES_PER_HOUR = 5;

export type User = {
  user_id: string;
  tenant_id: string;
  role: 'admin' | 'manager' | 'client';
  counterparty_id: string | null;
  counterparty_name: string | null;
  client_role: string | null;
  full_name: string;
  email: string | null;
};

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const codeHash = (userId: string, code: string) => sha256(`${userId}:${code}`);

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

/**
 * Выпускает код входа. Если email не найден, возвращает null — снаружи ответ одинаковый,
 * чтобы по форме входа нельзя было перебирать адреса.
 */
export async function issueLoginCode(email: string): Promise<{ userId: string; code: string } | 'rate_limited' | null> {
  const sql = db();
  const [user] = await sql`
    select p.user_id, p.tenant_id from profiles p
    left join counterparties c on c.id = p.counterparty_id
    where lower(p.email) = ${email} and p.active and coalesce(c.deleted, false) = false
    order by p.created_at
    limit 1`;
  if (!user) return null;

  const [{ n }] = await sql`
    select count(*)::int as n from login_codes
    where user_id = ${user.user_id} and created_at > now() - interval '1 hour'`;
  if (n >= CODES_PER_HOUR) return 'rate_limited';

  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  // Новый код отменяет прежние.
  await sql`update login_codes set used_at = now() where user_id = ${user.user_id} and used_at is null`;
  await sql`
    insert into login_codes (tenant_id, user_id, code_hash, expires_at)
    values (${user.tenant_id}, ${user.user_id}, ${codeHash(user.user_id, code)},
            now() + make_interval(mins => ${CODE_TTL_MIN}))`;
  return { userId: user.user_id, code };
}

export type VerifyResult = { ok: true; token: string; role: User['role'] } | { ok: false; message: string };

export async function verifyLoginCode(email: string, code: string, userAgent: string | null): Promise<VerifyResult> {
  const sql = db();
  const wrong = { ok: false as const, message: 'Код неверный или устарел. Запросите новый.' };
  return sql.begin(async (tx) => {
    const [row] = await tx`
      select lc.id, lc.code_hash, lc.attempts, p.user_id, p.tenant_id, p.role
      from login_codes lc
      join profiles p on p.user_id = lc.user_id
      where lower(p.email) = ${email} and p.active
        and lc.used_at is null and lc.expires_at > now()
      order by lc.created_at desc
      limit 1
      for update of lc`;
    if (!row) return wrong;
    if (row.attempts >= CODE_MAX_ATTEMPTS) {
      await tx`update login_codes set used_at = now() where id = ${row.id}`;
      return { ok: false as const, message: 'Слишком много попыток. Запросите новый код.' };
    }
    const expected = Buffer.from(row.code_hash, 'hex');
    const given = Buffer.from(codeHash(row.user_id, code.trim()), 'hex');
    if (!timingSafeEqual(expected, given)) {
      await tx`update login_codes set attempts = attempts + 1 where id = ${row.id}`;
      return wrong;
    }
    await tx`update login_codes set used_at = now() where id = ${row.id}`;

    const token = randomBytes(32).toString('base64url');
    await tx`
      insert into sessions (tenant_id, user_id, token_hash, user_agent, expires_at)
      values (${row.tenant_id}, ${row.user_id}, ${sha256(token)}, ${userAgent?.slice(0, 300) ?? null},
              now() + make_interval(days => ${SESSION_DAYS}))`;
    return { ok: true as const, token, role: row.role };
  });
}

export async function setSessionCookie(token: string) {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_DAYS * 24 * 3600,
  });
}

export async function endSession() {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (token) await db()`update sessions set revoked_at = now() where token_hash = ${sha256(token)}`;
  store.delete(SESSION_COOKIE);
}

/** Текущий пользователь (один запрос к базе на рендер страницы). */
export const currentUser = cache(async (): Promise<User | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const sql = db();
  const [u] = await sql`
    select p.user_id, p.tenant_id, p.role, p.counterparty_id, c.name as counterparty_name,
           p.client_role, p.full_name, p.email, s.id as session_id, s.last_seen_at
    from sessions s
    join profiles p on p.user_id = s.user_id
    left join counterparties c on c.id = p.counterparty_id
    where s.token_hash = ${sha256(token)} and s.revoked_at is null and s.expires_at > now()
      and p.active and coalesce(c.deleted, false) = false`;
  if (!u) return null;
  if (Date.now() - new Date(u.last_seen_at).getTime() > 3600_000) {
    await sql`update sessions set last_seen_at = now() where id = ${u.session_id}`;
  }
  const { session_id: _s, last_seen_at: _l, ...user } = u;
  return user as User;
});

export async function requireUser(): Promise<User> {
  const u = await currentUser();
  if (!u) redirect('/login');
  return u;
}

export async function requireClient(): Promise<User & { counterparty_id: string }> {
  const u = await requireUser();
  if (u.role !== 'client' || !u.counterparty_id) redirect('/manager');
  return u as User & { counterparty_id: string };
}

export async function requireManager(): Promise<User> {
  const u = await requireUser();
  if (u.role === 'client') redirect('/');
  return u;
}

export function actorOf(u: User): string {
  return `${u.role === 'client' ? 'client' : 'manager'}:${u.user_id}`;
}
