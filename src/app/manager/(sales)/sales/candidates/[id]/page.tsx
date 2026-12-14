import Link from 'next/link';
import { notFound } from 'next/navigation';
import { candidateDelete, candidateSave } from '@/app/actions/candidates';
import { ConfirmButton } from '@/components/ConfirmButton';
import { BusinessFields, ScoreBreakdown } from '@/components/Scoring';
import { Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtDateTime } from '@/lib/money';
import { CANDIDATE_STATUS, CANDIDATE_STATUSES, CITIES, getWeights, ratedList, type Biz } from '@/lib/portal/scoring';
import { normName } from '@/lib/tabular';

/** Карточка кандидата: анкета по шаблону «Оценка дистрибьюторов» и разбор балла. /new — новый кандидат. */
export default async function CandidateCard({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const user = await requireManager();
  const sql = db();
  const isNew = id === 'new';
  if (!isNew && !/^[0-9a-f-]{36}$/i.test(id)) notFound();

  const weights = await getWeights(sql, user.tenant_id);
  const [c] = isNew ? [null] : await sql`
    select d.*, p.full_name as updated_by_name, cp.name as counterparty_name
    from distributor_candidates d
    left join profiles p on p.user_id = d.updated_by
    left join counterparties cp on cp.id = d.counterparty_id
    where d.id = ${id} and d.tenant_id = ${user.tenant_id}`;
  if (!isNew && !c) notFound();

  const all = isNew ? [] : await ratedList(sql, user.tenant_id, weights, false);
  const me = all.find((r) => r.id === id);
  const sameCity = me ? all.filter((r) => normName(r.city) === normName(me.city)) : [];
  const counterparties = await sql`
    select id, name from counterparties where tenant_id = ${user.tenant_id} and not deleted order by name`;
  const cities = [...new Set([...CITIES, ...(await sql`select distinct city from distributor_candidates where tenant_id = ${user.tenant_id}`).map((r) => r.city as string)])];
  const business = (c?.business ?? {}) as Biz;
  const back = isNew ? '/manager/sales/candidates/new' : `/manager/sales/candidates/${id}`;

  return (
    <div className="stack">
      <div className="row"><Link href="/manager/sales/candidates" className="small">← Подбор дистрибьюторов</Link></div>
      <div className="page-head">
        <div>
          <h1>{isNew ? 'Новый кандидат' : c!.name}</h1>
          {!isNew && <p className="muted small" style={{ margin: 0 }}>{c!.city} · изменено {fmtDateTime(c!.updated_at)}{c!.updated_by_name && ` · ${c!.updated_by_name}`}</p>}
        </div>
      </div>
      <Flash ok={sp.ok} error={sp.err} />

      {!isNew && (
        <section className="card">
          <h2>Оценка</h2>
          <ScoreBreakdown score={me?.score ?? null} weights={weights} rank={me?.rank} rankOf={sameCity.length} />
          {sameCity.length > 1 && (
            <p className="small" style={{ marginBottom: 0 }}>
              <Link href={`/manager/sales/candidates?city=${encodeURIComponent(c!.city)}&clients=1`}>Сравнить со всеми в городе {c!.city} →</Link>
            </p>
          )}
        </section>
      )}

      <form action={candidateSave} className="stack">
        <input type="hidden" name="back" value={back} />
        {!isNew && <input type="hidden" name="id" value={id} />}
        <section className="card stack" style={{ gap: 12 }}>
          <h2 style={{ margin: 0 }}>Общая информация</h2>
          <div className="form-grid">
            <label className="field">Город
              <input name="city" defaultValue={c?.city ?? ''} list="cities" required maxLength={80} />
              <datalist id="cities">{cities.map((x) => <option key={x} value={x} />)}</datalist>
            </label>
            <label className="field">Название дистрибьютора
              <input name="name" defaultValue={c?.name ?? ''} required maxLength={200} />
            </label>
            <label className="field">Статус
              <select name="status" defaultValue={c?.status ?? 'new'}>
                {CANDIDATE_STATUSES.map((s) => <option key={s} value={s}>{CANDIDATE_STATUS[s]}</option>)}
              </select>
            </label>
            <label className="field">Контрагент после подключения
              <select name="counterparty_id" defaultValue={c?.counterparty_id ?? ''}>
                <option value="">—</option>
                {counterparties.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select>
            </label>
          </div>
          <p className="small muted" style={{ margin: 0 }}>Статус «Подключён» с выбранным контрагентом переносит эту анкету в его профиль «О бизнесе», если клиент её ещё не заполнял.</p>
        </section>

        <BusinessFields business={business} />

        <section className="card stack" style={{ gap: 12 }}>
          <h2 style={{ margin: 0 }}>10–11. Контакты и заметки</h2>
          <div className="form-grid">
            <label className="field" style={{ gridColumn: '1 / -1' }}>Контакты компании: ЛПР, телефон, адрес, сайт
              <textarea name="contacts" defaultValue={c?.contacts ?? ''} maxLength={1000} placeholder="Серик 8 707 370 0478" />
            </label>
            <label className="field" style={{ gridColumn: '1 / -1' }}>Комментарии и условия работы
              <textarea name="comment" defaultValue={c?.comment ?? ''} maxLength={3000} rows={4} placeholder="АКБ 1200, ОКБ 7000, ждём результаты мониторинга" />
            </label>
          </div>
        </section>

        <div className="row">
          <button className="btn primary">{isNew ? 'Добавить кандидата' : 'Сохранить и пересчитать'}</button>
          {c?.counterparty_id && <Link href={`/manager/sales/client/${c.counterparty_id}`} className="small">Клиент в CRM: {c.counterparty_name} →</Link>}
        </div>
      </form>

      {!isNew && (
        <form action={candidateDelete}>
          <input type="hidden" name="id" value={id} />
          <ConfirmButton className="btn small" tone="danger" title="Удалить кандидата?" message={`«${c!.name}» и его анкета будут удалены без возможности восстановить.`} confirmLabel="Удалить">Удалить кандидата</ConfirmButton>
        </form>
      )}
    </div>
  );
}
