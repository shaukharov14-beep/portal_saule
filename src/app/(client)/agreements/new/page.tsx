import Link from 'next/link';
import { newAgreement } from '@/app/actions/marketing';
import { AgreementForm, KindPicker } from '@/components/AgreementForms';
import { Flash } from '@/components/ui';
import { clientContext } from '@/lib/portal/context';
import { formData, KINDS } from '@/lib/portal/marketing';

export default async function NewAgreementPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const { user, sql } = await clientContext();
  const kind = sp.kind && KINDS[sp.kind] ? sp.kind : null;
  return (
    <div className="stack">
      <div className="page-head">
        <div><p className="small" style={{ margin: 0 }}><Link href="/agreements">← Соглашения</Link></p>
          <h1>Предложить соглашение</h1>
          <p className="muted" style={{ margin: 0 }}>{kind ? <Link href="/agreements/new">← другой вид</Link> : 'Выберите вид. Фабрика рассмотрит предложение и примет, отклонит или предложит свои условия.'}</p></div>
      </div>
      <Flash ok={sp.ok} error={sp.err} />
      {kind
        ? <AgreementForm kind={kind} action={newAgreement} data={await formData(sql, user.tenant_id, user.counterparty_id)} cancelHref="/agreements" />
        : <KindPicker base="/agreements/new" />}
    </div>
  );
}
