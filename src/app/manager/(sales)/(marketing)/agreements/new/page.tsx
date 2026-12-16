import Link from 'next/link';
import { newAgreement } from '@/app/actions/marketing';
import { AgreementForm, KindPicker } from '@/components/AgreementForms';
import { Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { formData, KINDS } from '@/lib/portal/marketing';

export default async function ManagerNewAgreementPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const kind = sp.kind && KINDS[sp.kind] ? sp.kind : null;
  const cps = await sql`select id, name from counterparties where tenant_id = ${user.tenant_id} and not deleted order by name`;
  const cp = cps.find((c) => c.id === sp.cp);
  return (
    <div className="stack">
      <div className="page-head">
        <div><p className="small" style={{ margin: 0 }}><Link href="/manager/agreements">← Соглашения</Link></p>
          <h1>Новое соглашение{cp ? ` — ${cp.name}` : ''}</h1></div>
      </div>
      <Flash ok={sp.ok} error={sp.err} />
      {!cp ? (
        <form method="get" className="card row" style={{ alignItems: 'end' }}>
          {kind && <input type="hidden" name="kind" value={kind} />}
          <label className="field">Контрагент
            <select name="cp" required defaultValue="">
              <option value="" disabled>Выберите…</option>
              {cps.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <button className="btn primary">Дальше</button>
        </form>
      ) : !kind ? (
        <><p className="muted" style={{ margin: 0 }}><Link href="/manager/agreements/new">← другой контрагент</Link></p>
          <KindPicker base="/manager/agreements/new" extra={`&cp=${cp.id}`} /></>
      ) : (
        <><p className="muted" style={{ margin: 0 }}><Link href={`/manager/agreements/new?cp=${cp.id}`}>← другой вид</Link></p>
          <AgreementForm kind={kind} action={newAgreement} data={await formData(sql, user.tenant_id, cp.id)}
            hidden={{ counterparty_id: cp.id }} cancelHref="/manager/agreements" /></>
      )}
    </div>
  );
}
