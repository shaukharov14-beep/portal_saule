'use server';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { endSession, issueLoginCode, normalizeEmail, setSessionCookie, verifyLoginCode } from '@/lib/auth';
import { sendLoginCode, showCodeOnScreen } from '@/lib/notify';

export type LoginState = { step: 'email' | 'code'; email?: string; message?: string; error?: string; devCode?: string };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function requestCode(_: LoginState, form: FormData): Promise<LoginState> {
  const email = normalizeEmail(String(form.get('email') ?? ''));
  if (!EMAIL_RE.test(email)) return { step: 'email', error: 'Введите email полностью, например buyer@company.kz' };

  let issued;
  try {
    issued = await issueLoginCode(email);
  } catch (e) {
    console.error('issueLoginCode', e);
    return { step: 'email', email, error: 'Портал временно недоступен. Попробуйте через минуту.' };
  }
  if (issued === 'rate_limited') {
    return { step: 'email', email, error: 'Слишком много запросов кода. Попробуйте через час или обратитесь к менеджеру.' };
  }

  const sameAnswer: LoginState = {
    step: 'code', email,
    message: `Если адрес ${email} зарегистрирован на портале, на него отправлен код. Он действует 10 минут.`,
  };
  if (!issued) return sameAnswer;

  if (showCodeOnScreen()) return { ...sameAnswer, message: 'Тестовый стенд: почта не подключена, код показан ниже.', devCode: issued.code };
  const delivery = await sendLoginCode(email, issued.code);
  if (!delivery.sent) {
    return { step: 'email', email, error: 'Не удалось отправить код. Сообщите вашему менеджеру КФ «Сауле».' };
  }
  return sameAnswer;
}

export async function verifyCode(prev: LoginState, form: FormData): Promise<LoginState> {
  const email = normalizeEmail(String(form.get('email') ?? ''));
  const code = String(form.get('code') ?? '').replace(/\D/g, '');
  if (code.length !== 6) return { ...prev, step: 'code', email, error: 'Код состоит из 6 цифр' };

  const ua = (await headers()).get('user-agent');
  let res;
  try {
    res = await verifyLoginCode(email, code, ua);
  } catch (e) {
    console.error('verifyLoginCode', e);
    return { ...prev, step: 'code', email, error: 'Портал временно недоступен. Попробуйте через минуту.' };
  }
  if (!res.ok) return { ...prev, step: 'code', email, error: res.message };
  await setSessionCookie(res.token);
  redirect(res.role === 'client' ? '/' : '/manager');
}

export async function logout() {
  await endSession();
  redirect('/login');
}
