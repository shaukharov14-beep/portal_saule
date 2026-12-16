import Link from 'next/link';
import { AgreementsTable } from '@/components/Agreements';
import { Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtMoneyRound } from '@/lib/money';
import { listAgreements } from '@/lib/portal/agreements';
import { KINDS } from '@/lib/portal/marketing';

export default async function ManagerAgreementsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const all = await listAgreements(sql, user.tenant_id);
  const show = sp.show ?? '';
  const rows = all.filter((a) => (show === 'wait' ? ['sent', 'counter'].includes(a.status) && !a.factory_accepted_at
    : show && KINDS[show] ? a.kind === show : true));
  const waiting = all.filter((a) => ['sent', 'counter'].includes(a.status) && !a.factory_accepted_at).length;
  const year = new Date().getFullYear();
  const budgets = await sql`
    select a.kind, sum(a.budget_kzt) as budget,
           coalesce(sum((select sum(r.amount_kzt) from agreement_reports r where r.agreement_id = a.id and r.status = 'accepted')), 0) as fact,
           count(*)::int as n,
           (select count(*)::int from agreement_reports r join agreements a2 on a2.id = r.agreement_id
             where a2.tenant_id = ${user.tenant_id} and a2.kind = a.kind and r.status = 'submitted') as pending
    from agreements a
    where a.tenant_id = ${user.tenant_id} and a.status = 'agreed' and a.budget_kzt is not null
      and a.valid_to >= ${`${year}-01-01`} and a.valid_from <= ${`${year}-12-31`}
    group by a.kind order by 2 desc`;
  return (
    <div className="stack">
      <div className="page-head">
        <div><h1>Маркетинговые соглашения</h1><p className="muted" style={{ margin: 0 }}>Скидки и спеццены с обязательством объёма, компенсация рекламы, мотивация, накопительные программы, акционные цены, семплинг. Предлагают обе стороны, действует после согласования обеими.</p></div>
        <Link href="/manager/agreements/new" className="btn primary">Новое соглашение</Link>
      </div>
      <Flash ok={sp.ok} error={sp.err} />
      {budgets.length > 0 && (
        <section className="card flush">
          <h2>Бюджеты {year}: согласовано и принято по отчётам</h2>
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Вид</th><th className="num">Соглашений</th><th className="num">Бюджет</th><th className="num">Принято</th><th className="num">Отчётов на проверке</th></tr></thead>
            <tbody>{budgets.map((b) => (
              <tr key={b.kind}><td>{KINDS[b.kind]?.label ?? b.kind}</td><td className="num">{b.n}</td>
                <td className="num">{fmtMoneyRound(String(b.budget), 'KZT')}</td><td className="num">{fmtMoneyRound(String(b.fact), 'KZT')}</td>
                <td className="num">{b.pending ? <span className="badge warn">{b.pending}</span> : '—'}</td></tr>
            ))}</tbody>
          </table></div>
        </section>
      )}
      <nav className="tabs" style={{ marginBottom: 0 }}>
        <Link href="/manager/agreements" aria-current={!show ? 'page' : undefined}>Все</Link>
        <Link href="/manager/agreements?show=wait" aria-current={show === 'wait' ? 'page' : undefined}>Ждут фабрику{waiting ? ` · ${waiting}` : ''}</Link>
        {Object.entries(KINDS).map(([k, m]) => <Link key={k} href={`/manager/agreements?show=${k}`} aria-current={show === k ? 'page' : undefined}>{m.short}</Link>)}
      </nav>
      <div className="card flush"><AgreementsTable rows={rows} base="/manager/agreements" showCounterparty /></div>
    </div>
  );
}
