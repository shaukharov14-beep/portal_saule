import { saveBusiness } from '@/app/actions/profile';
import { BusinessFields } from '@/components/Scoring';
import { Flash } from '@/components/ui';
import { requireClient } from '@/lib/auth';
import { db } from '@/lib/db';

/** Анкета бизнеса по шаблону оценки дистрибьюторов: портфель, команды и ТП, покрытие, логистика, склады. Видит менеджер фабрики. */
export default async function BusinessProfilePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireClient();
  const [p] = await db()`select business from counterparty_profiles where counterparty_id = ${user.counterparty_id}`;
  const b = (p?.business ?? {}) as Record<string, unknown>;

  return (
    <form action={saveBusiness} className="stack">
      <Flash ok={sp.ok} error={sp.err} />
      <p className="muted small" style={{ margin: 0 }}>Эти данные помогают фабрике планировать ассортимент, маркетинг и поддержку вашей команды. Видит только ваш менеджер КФ «Сауле».</p>
      <BusinessFields business={b} />
      <div><button className="btn primary">Сохранить</button></div>
    </form>
  );
}
