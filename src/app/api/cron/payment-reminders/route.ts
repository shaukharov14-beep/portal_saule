// Ежедневные напоминания об оплате (Vercel Cron). Выключено, пока не задано PAYMENT_REMINDERS_AUTO=1.
// Vercel передаёт заголовок Authorization: Bearer <CRON_SECRET>; без совпадения запрос отклоняется.
import { db } from '@/lib/db';
import { autoReminders } from '@/lib/portal/reminders';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) return new Response('forbidden', { status: 403 });
  if (process.env.PAYMENT_REMINDERS_AUTO !== '1') return Response.json({ ok: true, skipped: 'PAYMENT_REMINDERS_AUTO is off' });
  return Response.json({ ok: true, ...(await autoReminders(db())) });
}
