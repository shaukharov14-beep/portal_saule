'use client';

import { useRef } from 'react';
import { useFormStatus } from 'react-dom';

type Props = {
  children: React.ReactNode;
  title: string;
  message?: React.ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  className?: string;
  tone?: 'primary' | 'danger';
  disabled?: boolean;
  formAction?: (formData: FormData) => void | Promise<void>;
};

/**
 * Кнопка внутри <form>: сначала открывает окно подтверждения,
 * форма отправляется только по кнопке подтверждения в окне.
 */
export function ConfirmButton({
  children, title, message, confirmLabel, cancelLabel = 'Назад',
  className = 'btn', tone = 'primary', disabled, formAction,
}: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const { pending } = useFormStatus();
  const close = () => ref.current?.close();

  return (
    <>
      <button type="button" className={className} disabled={disabled || pending}
        onClick={() => ref.current?.showModal()}>
        {pending ? 'Отправка…' : children}
      </button>
      <dialog ref={ref} className="confirm" aria-label={title}
        onClick={(e) => { if (e.target === ref.current) close(); }}>
        <div className="confirm-body">
          <h2>{title}</h2>
          {message && <p>{message}</p>}
          <div className="row confirm-actions">
            <button type="button" className="btn" autoFocus onClick={close}>{cancelLabel}</button>
            <button type="submit" className={`btn ${tone === 'danger' ? 'danger-solid' : 'primary'}`}
              formAction={formAction} onClick={close}>
              {confirmLabel}
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
}
