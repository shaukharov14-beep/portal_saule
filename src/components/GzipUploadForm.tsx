'use client';

import type { ReactNode } from 'react';
import { useFormStatus } from 'react-dom';

/**
 * Форма загрузки большого файла через server action: браузер сжимает файл gzip перед отправкой
 * (у запроса предел 4,5 МБ; отчёт 1С .xls сжимается в 4–5 раз). Сервер распаковывает сам.
 */
export function GzipUploadForm({ action, className, children }: {
  action: (form: FormData) => Promise<void>; className?: string; children: ReactNode;
}) {
  return (
    <form className={className} action={async (form) => {
      const f = form.get('file');
      if (f instanceof File && f.size > 0 && typeof CompressionStream !== 'undefined') {
        const gz = await new Response(f.stream().pipeThrough(new CompressionStream('gzip'))).blob();
        if (gz.size > 4.4 * 1024 * 1024) {
          alert('Файл слишком большой даже в сжатом виде: выгрузите отчёт из 1С частями (например, по полугодиям).');
          return;
        }
        form.set('file', new File([gz], `${f.name}.gz`, { type: 'application/gzip' }));
      }
      await action(form);
    }}>
      {children}
    </form>
  );
}

export function SubmitButton({ children, pending, className = 'btn primary' }: { children: ReactNode; pending: string; className?: string }) {
  const { pending: busy } = useFormStatus();
  return <button className={className} disabled={busy}>{busy ? pending : children}</button>;
}
