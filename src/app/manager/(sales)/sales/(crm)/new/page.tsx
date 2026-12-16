import Link from 'next/link';
import { crmCreateCandidate } from '@/app/actions/crm';
import { BusinessFields } from '@/components/Scoring';
import { Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { CITIES } from '@/lib/portal/scoring';

/** Новый кандидат: контрагент портала без кода 1С. Анкета и оценка — в его карточке. */
export default async function NewCandidate({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  await requireManager();
  return (
    <div className="stack">
      <div className="row"><Link href="/manager/sales?view=board" className="small">← Воронка</Link></div>
      <div className="page-head"><div>
        <h1>Новый кандидат</h1>
        <p className="muted" style={{ margin: 0 }}>Кандидат сразу заводится как контрагент портала. Анкета — по шаблону оценки дистрибьюторов: что заполнено, то и даёт балл (0–100) и категорию A–D; дополнить можно позже в карточке. Клиентом кандидат станет после подписания договора на портале, тогда 1С заберёт его через обмен.</p>
      </div></div>
      <Flash ok={sp.ok} error={sp.err} />
      <form action={crmCreateCandidate} className="stack">
        <section className="card stack" style={{ gap: 12 }}>
        <h2 style={{ margin: 0 }}>Общая информация</h2>
        <div className="form-grid">
          <label className="field">Название дистрибьютора<input name="name" required maxLength={200} /></label>
          <label className="field">Город
            <input name="territory" list="cities" required maxLength={200} />
            <datalist id="cities">{CITIES.map((x) => <option key={x} value={x} />)}</datalist>
          </label>
        </div>
        <label className="field">Контакты: ЛПР, телефон, адрес, сайт<textarea name="contacts" maxLength={1000} /></label>
        <label className="field">Комментарий<textarea name="notes" maxLength={3000} /></label>
        </section>
        <BusinessFields business={{}} />
        <div><button className="btn primary">Добавить кандидата и посчитать балл</button></div>
      </form>
    </div>
  );
}
