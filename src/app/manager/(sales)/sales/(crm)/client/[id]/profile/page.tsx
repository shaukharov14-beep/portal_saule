import Link from 'next/link';
import { notFound } from 'next/navigation';
import { candidateDelete, candidateMerge } from '@/app/actions/candidates';
import { crmSaveProfile } from '@/app/actions/crm';
import { ConfirmButton } from '@/components/ConfirmButton';
import { CounterpartyHeader, cardInfo } from '@/components/CounterpartyHeader';
import { StageBadge } from '@/components/Sales';
import { BusinessFields, CategoryBadge, ScoreBreakdown } from '@/components/Scoring';
import { Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtDateTime } from '@/lib/money';
import { CITIES, coreName, getWeights, ratedList } from '@/lib/portal/scoring';
import { normName } from '@/lib/tabular';

/** Вкладка «Оценка и анкета» единой карточки: балл по шаблону оценки, анкета 1–9, контакты и заметки 10–11. */
export default async function CardProfile({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const user = await requireManager();
  const sql = db();
  const info = await cardInfo(sql, user.tenant_id, id);
  if (!info) notFound();

  const weights = await getWeights(sql, user.tenant_id);
  const all = await ratedList(sql, user.tenant_id, weights, true);
  const me = all.find((r) => r.id === id);
  const sameCity = me ? all.filter((r) => normName(r.city) === normName(me.city) && r.stage !== 'declined') : [];
  const [extra] = await sql`
    select a.contacts, a.notes, p.updated_at, u.full_name as updated_by_name
    from counterparties cp
    left join crm_accounts a on a.counterparty_id = cp.id
    left join counterparty_profiles p on p.counterparty_id = cp.id
    left join profiles u on u.user_id = p.updated_by
    where cp.id = ${id}`;
  const cities = [...new Set([...CITIES, ...all.map((r) => r.city).filter((c) => c !== 'Город не указан')])];
  const editableName = info.source === 'portal' && !info.guid_1c;
  const isCandidate = !info.is_client && info.source === 'portal';
  // Кандидат может оказаться действующим клиентом: похожие по названию — первыми.
  const clients = isCandidate
    ? (await sql<{ id: string; name: string }[]>`
        select id, name from counterparties where tenant_id = ${user.tenant_id} and not deleted and client_since is not null order by name`)
        .map((c) => ({ ...c, similar: (() => { const a = coreName(c.name), b = coreName(info.name); return !!a && !!b && (a.includes(b) || b.includes(a)); })() }))
        .sort((x, y) => Number(y.similar) - Number(x.similar))
    : [];

  return (
    <div className="stack">
      <CounterpartyHeader sql={sql} tenantId={user.tenant_id} info={info} />
      <Flash ok={sp.ok} error={sp.err} />

      <section className="card">
        <h2>Оценка дистрибьютора</h2>
        <ScoreBreakdown score={me?.score ?? null} weights={weights} rank={me?.rank} rankOf={sameCity.length} />
        <p className="small muted" style={{ marginBottom: 0 }}>Балл считается сам по анкете ниже (параметры 1–9) — после сохранения. Веса и нормативы — <Link href="/manager/sales/scoring">CRM → Шкала оценки</Link>.</p>
      </section>

      {me && sameCity.length > 1 && (
        <section className="card flush">
          <h2>Рейтинг в городе {me.city}</h2>
          <div className="table-wrap"><table className="data">
            <thead><tr><th className="num">Место</th><th>Дистрибьютор</th><th>Этап</th><th className="num">Балл</th><th>Категория</th></tr></thead>
            <tbody>
              {[...sameCity].sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9) || a.name.localeCompare(b.name, 'ru')).map((r) => (
                <tr key={r.id} aria-current={r.id === id ? 'true' : undefined} style={r.id === id ? { fontWeight: 600 } : undefined}>
                  <td className="num">{r.rank ?? '—'}</td>
                  <td>{r.id === id ? r.name : <Link href={`/manager/sales/client/${r.id}/profile`}>{r.name}</Link>}</td>
                  <td><StageBadge stage={r.stage} /></td>
                  <td className="num">{r.score ? r.score.total.toLocaleString('ru-RU', { minimumFractionDigits: 1 }) : '—'}</td>
                  <td>{r.score ? <CategoryBadge cat={r.score.category} /> : <span className="small muted">анкета не заполнена</span>}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </section>
      )}

      <form action={crmSaveProfile} className="stack">
        <input type="hidden" name="counterparty_id" value={id} />
        <section className="card stack" style={{ gap: 12 }}>
          <h2 style={{ margin: 0 }}>Общая информация</h2>
          <div className="form-grid">
            <label className="field">Название дистрибьютора
              <input name="name" defaultValue={info.name} disabled={!editableName} maxLength={200} />
            </label>
            <label className="field">Город (территория)
              <input name="territory" defaultValue={info.territory ?? ''} list="cities" maxLength={200} />
              <datalist id="cities">{cities.map((x) => <option key={x} value={x} />)}</datalist>
            </label>
          </div>
          {!editableName && <p className="small muted" style={{ margin: 0 }}>Название клиента ведёт 1С.</p>}
          {info.is_client && <p className="small muted" style={{ margin: 0 }}>Анкету «О бизнесе» клиент заполняет сам в профиле портала; правки менеджера видны клиенту.</p>}
        </section>

        <BusinessFields business={info.business} />

        <section className="card stack" style={{ gap: 12 }}>
          <h2 style={{ margin: 0 }}>10–11. Контакты и заметки</h2>
          <div className="form-grid">
            <label className="field" style={{ gridColumn: '1 / -1' }}>Контакты компании: ЛПР, телефон, адрес, сайт
              <textarea name="contacts" defaultValue={extra?.contacts ?? ''} maxLength={1000} placeholder="Серик 8 707 370 0478" />
            </label>
            <label className="field" style={{ gridColumn: '1 / -1' }}>Комментарии и условия работы
              <textarea name="notes" defaultValue={extra?.notes ?? ''} maxLength={3000} rows={4} placeholder="АКБ 1200, ОКБ 7000, ждём результаты мониторинга" />
            </label>
          </div>
          <p className="small muted" style={{ margin: 0 }}>Видят только сотрудники фабрики.</p>
        </section>

        <div className="row">
          <button className="btn primary">Сохранить и пересчитать</button>
          {extra?.updated_at && <span className="small muted">Анкета изменена {fmtDateTime(extra.updated_at)}{extra.updated_by_name && ` · ${extra.updated_by_name}`}</span>}
        </div>
      </form>

      {isCandidate && clients.length > 0 && (
        <form action={candidateMerge} className="card" style={{ marginBottom: 12 }}>
          <input type="hidden" name="id" value={id} />
          <h3 style={{ marginTop: 0 }}>Это наш действующий клиент?</h3>
          <p className="muted">Оценка, анкета (если у клиента она пустая), контакты, заметки, журнал и файлы перейдут в карточку клиента, кандидат исчезнет из воронки.</p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <select name="client" required defaultValue={clients[0].similar ? clients[0].id : ''}>
              <option value="" disabled>Выберите клиента</option>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.similar ? '★ ' : ''}{c.name}</option>)}
            </select>
            <ConfirmButton className="btn small" title="Объединить с клиентом?" message={`«${info.name}» станет частью карточки выбранного клиента. Отменить нельзя.`} confirmLabel="Объединить">Объединить с клиентом</ConfirmButton>
          </div>
        </form>
      )}

      {isCandidate && (
        <form action={candidateDelete}>
          <input type="hidden" name="id" value={id} />
          <ConfirmButton className="btn small" tone="danger" title="Удалить кандидата?" message={`«${info.name}» пропадёт из воронки. Если просто не договорились — лучше этап «Отказ».`} confirmLabel="Удалить">Удалить кандидата</ConfirmButton>
        </form>
      )}
    </div>
  );
}
