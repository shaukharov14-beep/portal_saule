'use client';

/** Список, который сразу применяет выбор (кнопка «Показать» остаётся для работы без JS). */
export function AutoSubmitSelect(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} onChange={(e) => e.currentTarget.form?.requestSubmit()} />;
}
