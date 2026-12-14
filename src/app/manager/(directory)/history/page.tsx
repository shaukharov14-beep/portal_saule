import Link from 'next/link';
import { Empty } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtDate, todayKz } from '@/lib/money';
import { CHANGE_KINDS, loadChanges, type Change } from '@/lib/portal/changelog';

type SP = Record<string, string | undefined>;
const isDate = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
const UUID_RE = /^[0-9a-f-]{36}$/i;
const shiftDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const kzDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty' }).format(new Date(iso));
const kzTime = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { timeZone: 'Asia/Almaty', hour: '2-digit', minute: '2-digit' });

const SIDE: Record<string, { label: string; tone: string }> = {
  factory: { label: 'фабрика', tone: '' },
  client: { label: 'клиент', tone: 'info' },
  '1c': { label: 'из 1С', tone: 'accent' },
};

/** Журнал изменений: что поменялось в договорах, соглашениях, ценах и правилах — и кого спросить. */
export default async function ChangeLogPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const today = todayKz();
  const to = isDate(sp.to) ? sp.to! : today;
  const from0 = isDate(sp.from) ? sp.from! : shiftDays(to, -30);
  const from = from0 > to ? to : from0;
  const kind = sp.kind && sp.kind in CHANGE_KINDS ? sp.kind : '';
  const cp = sp.cp && UUID_RE.test(sp.cp) ? sp.cp : '';

  const [{ rows, truncated }, cps] = await Promise.all([
    loadChanges(sql, user.tenant_id, { from, to, kind: kind || undefined, cp: cp || undefined }),
    sql`select id, name from counterparties where tenant_id = ${user.tenant_id} and not deleted order by name`,
  ]);
  const byDay = rows.reduce((m, r) => {
    const d = kzDay(r.at);
    m.set(d, [...(m.get(d) ?? []), r]);
    return m;
  }, new Map<string, Change[]>());
  const counts = rows.reduce((m, r) => m.set(r.kind, (m.get(r.kind) ?? 0) + 1), new Map<string, number>());
  const href = (o: SP) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ from, to, kind: kind || undefined, cp: cp || undefined, ...o })) if (v) q.set(k, v);
    return `/manager/history?${q}`;
  };

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Журнал изменений</h1>
          <p className="muted" style={{ margin: 0 }}>
            Что менялось в договорах, маркетинговых соглашениях, ценах, себестоимости, реквизитах фабрики и правилах плана: кто, когда и что именно.
            Если изменение выглядит странно, спросите автора или ответственного за клиента. Контакты указаны в строке.
          </p>
        </div>
      </div>

      <section className="card">
        <form method="get" className="form-grid" style={{ alignItems: 'end' }}>
          <label className="field">С
            <input type="date" name="from" defaultValue={from} max={today} />
          </label>
          <label className="field">По
            <input type="date" name="to" defaultValue={to} max={today} />
          </label>
          <label className="field">Что
            <select name="kind" defaultValue={kind}>
              <option value="">Всё</option>
              {Object.entries(CHANGE_KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </label>
          <label className="field">Контрагент
            <select name="cp" defaultValue={cp}>
              <option value="">Все</option>
              {cps.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <div><button className="btn">Показать</button></div>
        </form>
        <p className="small muted" style={{ margin: '10px 0 0' }}>
          Быстро: <Link href={href({ from: shiftDays(today, -7), to: today })}>неделя</Link>
          {' · '}<Link href={href({ from: shiftDays(today, -30), to: today })}>30 дней</Link>
          {' · '}<Link href={href({ from: shiftDays(today, -90), to: today })}>квартал</Link>
          {kind || cp ? <>{' · '}<Link href={href({ kind: '', cp: '' })}>сбросить фильтры</Link></> : null}
          {cp ? ' · по контрагенту цены и себестоимость не показываются (они общие)' : null}
        </p>
      </section>

      {rows.length > 0 && !kind && (
        <p className="small muted" style={{ margin: 0 }}>
          {[...counts].map(([k, n], i) => (
            <span key={k}>{i ? ' · ' : ''}<Link href={href({ kind: k })}>{CHANGE_KINDS[k]}</Link>: {n}</span>
          ))}
        </p>
      )}

      <section className="card flush">
        {rows.length === 0 ? <Empty>За {fmtDate(from)} – {fmtDate(to)} изменений нет.</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th style={{ width: 64 }}>Время</th><th>Что изменилось</th><th className="hide-sm">Контрагент</th><th>Кто</th></tr></thead>
            <tbody>
              {[...byDay].flatMap(([day, list]) => [
                <tr key={day}><td colSpan={4} className="small" style={{ background: 'var(--bg)' }}><strong>{fmtDate(day)}</strong> <span className="muted">· {list.length}</span></td></tr>,
                ...list.map((r, i) => (
                  <tr key={`${day}-${i}`}>
                    <td className="small muted">{kzTime(r.at)}</td>
                    <td>
                      <div className="small muted">{CHANGE_KINDS[r.kind]}</div>
                      {r.href ? <Link href={r.href}><strong>{r.title}</strong></Link> : <strong>{r.title}</strong>}
                      {r.lines.length > 0 && (
                        <ul className="small" style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                          {r.lines.map((l, j) => <li key={j}>{l}</li>)}
                        </ul>
                      )}
                    </td>
                    <td className="hide-sm small">
                      {r.cpId ? <Link href={`/manager/sales/client/${r.cpId}`}>{r.cpName}</Link> : <span className="muted">—</span>}
                      {r.owner && <div className="muted">ответственный: {r.owner}</div>}
                    </td>
                    <td className="small">
                      {r.whoSide === '1c' ? null : r.who ?? <span className="muted">не указан</span>}
                      {r.whoSide && <> <span className={`badge ${SIDE[r.whoSide].tone}`}>{SIDE[r.whoSide].label}</span></>}
                      {r.whoContact && <div className="muted">{r.whoContact}</div>}
                    </td>
                  </tr>
                )),
              ])}
            </tbody>
          </table></div>
        )}
      </section>
      {truncated && <p className="small muted" style={{ margin: 0 }}>Показаны последние 500 изменений — сузьте период или выберите раздел.</p>}
    </div>
  );
}
