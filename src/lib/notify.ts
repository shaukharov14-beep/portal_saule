// Доставка кода входа. Сейчас — email через Resend (если задан RESEND_API_KEY).
// SMS и SMTP добавятся отдельным адаптером: интерфейс sendLoginCode не изменится.

export type Delivery = { sent: true } | { sent: false; reason: string };

export async function sendLoginCode(email: string, code: string): Promise<Delivery> {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.MAIL_FROM;
  if (!key || !from) return { sent: false, reason: 'not_configured' };

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from,
      to: [email],
      subject: `Код входа: ${code}`,
      text: `Ваш код для входа в портал КФ «Сауле»: ${code}\n\nКод действует 10 минут. Если вы не запрашивали код, просто удалите это письмо.`,
    }),
  });
  if (!res.ok) {
    console.error('login code email failed', res.status, await res.text().catch(() => ''));
    return { sent: false, reason: 'send_failed' };
  }
  return { sent: true };
}

/** Тестовый стенд: показывать код прямо на экране входа, пока почта не настроена. Никогда не включать с реальными пользователями. */
export function showCodeOnScreen(): boolean {
  return process.env.AUTH_SHOW_CODE === '1';
}

/** Письмо через Resend (если задан RESEND_API_KEY и MAIL_FROM): уведомления портала. */
export async function sendMail(to: string[], subject: string, text: string): Promise<Delivery> {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.MAIL_FROM;
  if (!key || !from) return { sent: false, reason: 'not_configured' };
  if (!to.length) return { sent: false, reason: 'no_recipients' };
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to, subject, text }),
  });
  if (!res.ok) {
    console.error('mail failed', res.status, await res.text().catch(() => ''));
    return { sent: false, reason: 'send_failed' };
  }
  return { sent: true };
}
