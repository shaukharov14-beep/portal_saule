'use client';
import { useActionState, useState } from 'react';
import { requestCode, verifyCode, type LoginState } from '@/app/actions/auth';

export function LoginForm() {
  const [sent, sendAction, sending] = useActionState<LoginState, FormData>(requestCode, { step: 'email' });
  const [checked, checkAction, checking] = useActionState<LoginState, FormData>(verifyCode, { step: 'code' });
  const [again, setAgain] = useState(false);

  if (sent.step === 'code' && !again) {
    return (
      <form action={checkAction} className="stack" style={{ gap: 14 }}>
        <p className="muted">{sent.message}</p>
        {sent.devCode && <div className="alert info">Код: <strong>{sent.devCode}</strong></div>}
        <input type="hidden" name="email" value={sent.email} />
        <label className="field">
          Код из письма
          <input className="code-input" name="code" inputMode="numeric" autoComplete="one-time-code"
            maxLength={6} pattern="\d{6}" required autoFocus defaultValue={sent.devCode} />
        </label>
        {checked.error && <div className="alert bad">{checked.error}</div>}
        <button className="btn primary" disabled={checking}>{checking ? 'Проверяем…' : 'Войти'}</button>
        <button type="button" className="btn link" onClick={() => setAgain(true)}>Другой email или новый код</button>
      </form>
    );
  }

  return (
    <form action={(f) => { setAgain(false); sendAction(f); }} className="stack" style={{ gap: 14 }}>
      <label className="field">
        Рабочий email
        <input type="email" name="email" autoComplete="email" required autoFocus defaultValue={sent.email}
          placeholder="buyer@company.kz" />
      </label>
      {sent.error && <div className="alert bad">{sent.error}</div>}
      <button className="btn primary" disabled={sending}>{sending ? 'Отправляем…' : 'Получить код'}</button>
      <p className="small muted" style={{ margin: 0 }}>
        Доступ выдаёт ваш менеджер КФ «Сауле». Пароль не нужен — каждый раз приходит одноразовый код.
      </p>
    </form>
  );
}
