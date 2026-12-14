import Link from 'next/link';
import { candidatesImport } from '@/app/actions/candidates';
import { CategoryBadge } from '@/components/Scoring';
import { Empty, Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { StageBadge } from '@/components/Sales';
import { CANDIDATE_STAGES, STAGE_LABEL } from '@/lib/portal/crm';
import { businessChoiceLabel, CATEGORIES, getWeights, ratedList, totals, type Rated } from '@/lib/portal/scoring';
import { normName, TABLE_ACCEPT } from '@/lib/tabular';

const fmt = (v: unknown) => (typeof v === 'number' ? v.toLocaleString('ru-RU') : '');
const score1 = (v: number) => v.toLocaleString('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Рейтинг кандидатов по городам (шаблон директора по продажам «Оценка дистрибьюторов РК»). Это вид воронки «Продажи»:
 *  кандидаты — контрагенты портала до подписания договора; карточка каждого — общая карточка дистрибьютора. */
export default async function CandidatesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const view = sp.view === 'cities' ? 'cities' : 'list';
  const withClients = sp.clients === '1';
  const weights = await getWeights(sql, user.tenant_id);
  const all = await ratedList(sql, user.tenant_id, weights, withClients);

  const cityQ = sp.city ?? '';
  const cat = sp.cat ?? '';
  const status = sp.status ?? '';
  const rows = all
    .filter((r) => !cityQ || normName(r.city) === normName(cityQ))
    .filter((r) => !cat || r.score?.category === cat)
    .filter((r) => (status ? r.stage === status : r.stage !== 'declined' || r.kind === 'client'));

  // Группы по городам: города с лучшим лидером — выше; внутри — по баллу.
  const groups = new Map<string, Rated[]>();
  for (const r of rows) {
    const k = normName(r.city);
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const byScore = (a: Rated, b: Rated) => (b.score?.total ?? -1) - (a.score?.total ?? -1) || a.name.localeCompare(b.name, 'ru');
  const cityList = [...groups.values()].map((g) => g.sort(byScore))
    .sort((a, b) => a[0].city.localeCompare(b[0].city, 'ru'));
  const cityNames = [...new Set(all.map((r) => r.city))].sort((a, b) => a.localeCompare(b, 'ru'));

  const cands = all.filter((r) => r.kind === 'candidate');
  const catCount = (c: string) => cands.filter((r) => r.score?.category === c).length;
  const inWork = cands.filter((r) => r.stage === 'talks' || r.stage === 'monitoring').length;

  const params = { view, clients: withClients ? '1' : undefined, city: cityQ || undefined, cat: cat || undefined, status: status || undefined };
  const href = (patch: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...params, ...patch })) if (v) u.set(k, v);
    const q = u.toString();
    return `/manager/sales/candidates${q ? `?${q}` : ''}`;
  };

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Рейтинг кандидатов</h1>
          <p className="muted" style={{ margin: 0 }}>Сравнительная оценка по ключевым городам: анкета из 11 параметров, итоговый балл 0–100, категория A/B/C/D и ранг в городе. Кандидаты — те же карточки, что на доске «Клиенты» в колонках кандидатов.</p>
        </div>
        <div className="row">
          <Link href="/manager/sales/candidates/settings" className="btn">Веса и шкала</Link>
          <Link href="/manager/sales/new" className="btn primary">Добавить кандидата</Link>
        </div>
      </div>
      <Flash ok={sp.ok} error={sp.err} />

      <div className="tiles">
        <div className="tile">
          <div className="label">Кандидатов</div>
          <div className="value">{cands.length}</div>
          <div className="hint">в {new Set(cands.map((r) => normName(r.city))).size} городах</div>
        </div>
        {CATEGORIES.slice(0, 2).map((c) => (
          <Link key={c.cat} href={href({ cat: cat === c.cat ? undefined : c.cat, view: 'list' })} className="tile tile-link">
            <div className="label">Категория {c.cat}</div>
            <div className="value">{catCount(c.cat)}</div>
            <div className="hint">{c.label.toLowerCase()} — {c.hint}</div>
          </Link>
        ))}
        <Link href={href({ status: status === 'talks' ? undefined : 'talks', view: 'list' })} className="tile tile-link" title="показать этап «Переговоры»">
          <div className="label">В работе</div>
          <div className="value">{inWork}</div>
          <div className="hint">переговоры и мониторинг</div>
        </Link>
      </div>

      <div className="row">
        <div className="seg" role="group" aria-label="Вид">
          <Link href={href({ view: 'list' })} aria-current={view === 'list' ? 'page' : undefined}>Оценка</Link>
          <Link href={href({ view: 'cities' })} aria-current={view === 'cities' ? 'page' : undefined}>Сводка по городам</Link>
        </div>
        <form className="row" method="get" style={{ flex: 1 }}>
          <input type="hidden" name="view" value={view} />
          <select name="city" defaultValue={cityQ} aria-label="Город">
            <option value="">Все города</option>
            {cityNames.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          {view === 'list' && (
            <>
              <select name="cat" defaultValue={cat} aria-label="Категория">
                <option value="">Все категории</option>
                {CATEGORIES.map((c) => <option key={c.cat} value={c.cat}>{c.cat} — {c.label}</option>)}
              </select>
              <select name="status" defaultValue={status} aria-label="Этап">
                <option value="">Все этапы, кроме отказа</option>
                {[...CANDIDATE_STAGES, 'declined'].map((s) => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}
              </select>
            </>
          )}
          <label className="row small" style={{ gap: 6 }}>
            <input type="checkbox" name="clients" value="1" defaultChecked={withClients} />
            Сравнить с нашими клиентами
          </label>
          <button className="btn">Применить</button>
        </form>
      </div>

      {all.length === 0 ? (
        <div className="card"><Empty>Кандидатов пока нет. Добавьте вручную или загрузите таблицу «Оценка дистрибьюторов» ниже.</Empty></div>
      ) : view === 'cities' ? (
        <CitySummary groups={cityList} />
      ) : rows.length === 0 ? (
        <div className="card"><Empty>Под фильтр никто не подходит.</Empty></div>
      ) : (
        <section className="card flush">
          <div className="table-wrap">
            <table className="data scoring">
              <thead>
                <tr>
                  <th>Дистрибьютор</th><th className="num">Балл</th><th>Кат.</th><th className="num">Ранг</th><th>Портфель</th>
                  <th className="num">Команд</th><th className="num">ТП всего</th>
                  <th className="num">KA</th><th className="num">BC</th><th className="num">OSDO</th><th className="num">Близ. рег.</th><th className="num">Дальн. рег.</th>
                  <th>Филиалы</th><th>Сети (KA)</th>
                  <th className="num">Машин</th><th>Доставка</th><th className="num">Склад, м²</th>
                  <th>Комментарий</th>
                </tr>
              </thead>
              <tbody>
                {cityList.map((g) => [
                  <tr key={`g-${g[0].city}`} className="group"><td colSpan={18}>{g[0].city} · {g.length}</td></tr>,
                  ...g.map((r) => <Row key={`${r.kind}-${r.id}`} r={r} />),
                ])}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="card">
        <h2>Загрузить из Excel</h2>
        <p className="small muted" style={{ marginTop: 0 }}>
          Лист «Оценка дистрибьюторов» по шаблону: колонки «Город», «Название дистрибьютора» и параметры 1–11. Строки без названия пропускаются,
          итоги, баллы и ранги из файла не берутся — портал считает их сам по текущим весам. Каждая строка становится кандидатом (контрагентом портала на этапе «Новый кандидат»);
          если кандидат с тем же городом и названием уже есть, его анкета обновляется. Анкеты клиентов из файла не меняются.
        </p>
        <form action={candidatesImport} className="row">
          <input type="file" name="file" accept={TABLE_ACCEPT} required />
          <button className="btn">Загрузить</button>
        </form>
      </section>
    </div>
  );
}

function Row({ r }: { r: Rated }) {
  const b = r.business;
  const t = totals(b);
  const link = `/manager/sales/client/${r.id}/profile`;
  return (
    <tr className={r.kind === 'client' ? 'is-client' : undefined}>
      <td style={{ minWidth: 170 }}>
        <Link href={link}><strong>{r.name}</strong></Link>
        <div>{r.kind === 'client' ? <span className="badge accent">наш клиент</span> : <StageBadge stage={r.stage} />}</div>
      </td>
      <td className="num score">{r.score ? score1(r.score.total) : <span className="muted">—</span>}</td>
      <td><CategoryBadge cat={r.score?.category} /></td>
      <td className="num">{r.rank ?? ''}</td>
      <td className="clip" title={String(b.portfolio ?? '')}>{String(b.portfolio ?? '') || <span className="muted">—</span>}</td>
      <td className="num">{fmt(b.teams)}</td>
      <td className="num"><strong>{fmt(t.reps)}</strong></td>
      <td className="num">{fmt(b.reps_ka)}</td>
      <td className="num">{fmt(b.reps_bc)}</td>
      <td className="num">{fmt(b.reps_osdo)}</td>
      <td className="num">{fmt(b.reps_near)}</td>
      <td className="num">{fmt(b.reps_far)}</td>
      <td className="clip" title={[businessChoiceLabel('branches_kind', b.branches_kind), b.branches].filter(Boolean).join(': ')}>{businessChoiceLabel('branches_kind', b.branches_kind) || <span className="muted">—</span>}</td>
      <td className="clip" title={String(b.ka_details ?? '')}>{businessChoiceLabel('ka_work', b.ka_work) || <span className="muted">—</span>}</td>
      <td className="num" title={`город ${fmt(b.trucks_city) || 0} · близкие ${fmt(b.trucks_near) || 0} · дальние ${fmt(b.trucks_far) || 0}`}>{fmt(t.trucks)}</td>
      <td>{businessChoiceLabel('delivery_mode', b.delivery_mode) || <span className="muted">—</span>}</td>
      <td className="num" title={`мороз. ${fmt(b.wh_frozen_m2) || 0} · холод. ${fmt(b.warehouse_cold_m2) || 0} · сухой ${fmt(b.warehouse_dry_m2) || 0}`}>{fmt(t.warehouse)}</td>
      <td className="clip" title={r.notes ?? ''}>{r.notes || <span className="muted">—</span>}</td>
    </tr>
  );
}

/** Лист «Сводка по городам»: заполнено, команды, ТП, машины, склады, средний и максимальный балл, лидер. */
function CitySummary({ groups }: { groups: Rated[][] }) {
  const sum = (g: Rated[], f: (r: Rated) => number | null) => g.reduce((s, r) => s + (f(r) ?? 0), 0);
  return (
    <section className="card flush">
      <div className="table-wrap">
        <table className="data scoring">
          <thead>
            <tr>
              <th>Город</th><th className="num">Заполнено</th><th className="num">Команд</th><th className="num">ТП</th>
              <th className="num">Машин</th><th className="num">Склады, м²</th><th className="num">Средний балл</th><th className="num">Макс. балл</th>
              <th>Лидер города</th><th>Кат.</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => {
              const scored = g.filter((r) => r.score && r.score.total > 0);
              const avg = scored.length ? sum(scored, (r) => r.score!.total) / scored.length : null;
              const leader = g.find((r) => r.rank === 1 && r.score);
              return (
                <tr key={g[0].city}>
                  <td><Link href={`/manager/sales/candidates?city=${encodeURIComponent(g[0].city)}${g.some((r) => r.kind === 'client') ? '&clients=1' : ''}`}>{g[0].city}</Link></td>
                  <td className="num">{g.length}</td>
                  <td className="num">{sum(g, (r) => (typeof r.business.teams === 'number' ? r.business.teams : 0)).toLocaleString('ru-RU')}</td>
                  <td className="num">{sum(g, (r) => totals(r.business).reps).toLocaleString('ru-RU')}</td>
                  <td className="num">{sum(g, (r) => totals(r.business).trucks).toLocaleString('ru-RU')}</td>
                  <td className="num">{sum(g, (r) => totals(r.business).warehouse).toLocaleString('ru-RU')}</td>
                  <td className="num">{avg !== null ? score1(avg) : '—'}</td>
                  <td className="num score">{leader ? score1(leader.score!.total) : '—'}</td>
                  <td>{leader ? <>{leader.name}{leader.kind === 'client' && <span className="badge accent" style={{ marginLeft: 6 }}>наш клиент</span>}</> : <span className="muted">—</span>}</td>
                  <td><CategoryBadge cat={leader?.score?.category} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
