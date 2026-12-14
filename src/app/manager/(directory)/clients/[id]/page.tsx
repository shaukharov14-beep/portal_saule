import { redirect } from 'next/navigation';

/** Старый адрес карточки контрагента: теперь это вкладка «Документы и доступ» единой карточки в «Продажах». */
export default async function OldClientCard({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const q = new URLSearchParams(Object.entries(sp).filter(([, v]) => v !== undefined) as [string, string][]).toString();
  redirect(`/manager/sales/client/${encodeURIComponent(id)}/documents${q ? `?${q}` : ''}`);
}
