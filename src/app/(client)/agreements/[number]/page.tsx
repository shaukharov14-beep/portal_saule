import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  agreementAccept, agreementCancel, agreementComment, agreementCounter, agreementReject, agreementReport,
} from '@/app/actions/marketing';
import { ReportForm } from '@/components/AgreementForms';
import { AgreementStateBadge, AgreementView } from '@/components/Agreements';
import { Flash } from '@/components/ui';
import { todayKz } from '@/lib/money';
import { clientContext } from '@/lib/portal/context';
import { loadAgreement } from '@/lib/portal/agreements';
import { KINDS } from '@/lib/portal/marketing';

export default async function ClientAgreementPage({ params, searchParams }: {
  params: Promise<{ number: string }>; searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [{ number }, sp] = await Promise.all([params, searchParams]);
  const { user, sql } = await clientContext();
  const data = await loadAgreement(sql, user.tenant_id, decodeURIComponent(number), user.counterparty_id);
  if (!data) notFound();
  const a = data.agreement;
  const canReport = KINDS[a.kind]?.budget && a.status === 'agreed' && !a.cancelled_from
    && todayKz() >= String(a.valid_from instanceof Date ? a.valid_from.toISOString() : a.valid_from).slice(0, 10)
    && (data.budget?.free ?? 0) > 0;
  return (
    <div className="stack">
      <div className="page-head">
        <div><p className="small" style={{ margin: 0 }}><Link href="/agreements">← Соглашения</Link></p>
          <h1>{a.title ?? 'Соглашение'} {a.number} <AgreementStateBadge a={a as never} /></h1></div>
      </div>
      <Flash ok={sp.ok} error={sp.err} />
      <AgreementView data={data} orderBase="/orders" side="client"
        actions={{ accept: agreementAccept, reject: agreementReject, counter: agreementCounter, cancel: agreementCancel, comment: agreementComment }}
        reportForm={canReport && <ReportForm action={agreementReport} number={a.number} free={data.budget!.free} />} />
    </div>
  );
}
