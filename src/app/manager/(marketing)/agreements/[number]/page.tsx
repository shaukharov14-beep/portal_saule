import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  agreementAccept, agreementCancel, agreementComment, agreementCounter, agreementDecide, agreementReject,
} from '@/app/actions/marketing';
import { AgreementStateBadge, AgreementView } from '@/components/Agreements';
import { Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { loadAgreement } from '@/lib/portal/agreements';

export default async function ManagerAgreementPage({ params, searchParams }: {
  params: Promise<{ number: string }>; searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [{ number }, sp] = await Promise.all([params, searchParams]);
  const user = await requireManager();
  const data = await loadAgreement(db(), user.tenant_id, decodeURIComponent(number));
  if (!data) notFound();
  const a = data.agreement;
  return (
    <div className="stack">
      <div className="page-head">
        <div><p className="small" style={{ margin: 0 }}><Link href="/manager/agreements">← Соглашения</Link></p>
          <h1>{a.title ?? 'Соглашение'} {a.number} <AgreementStateBadge a={a as never} /></h1>
          <p className="muted" style={{ margin: 0 }}><Link href={`/manager/sales/client/${a.counterparty_id}/documents`}>{a.counterparty_name}</Link></p></div>
      </div>
      <Flash ok={sp.ok} error={sp.err} />
      <AgreementView data={data} orderBase="/manager/orders" side="factory"
        actions={{ accept: agreementAccept, reject: agreementReject, counter: agreementCounter, cancel: agreementCancel, comment: agreementComment, decide: agreementDecide }} />
    </div>
  );
}
