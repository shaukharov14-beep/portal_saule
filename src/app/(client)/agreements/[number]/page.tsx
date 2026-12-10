import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AgreementStateBadge, AgreementView } from '@/components/Agreements';
import { clientContext } from '@/lib/portal/context';
import { loadAgreement } from '@/lib/portal/agreements';

export default async function ClientAgreementPage({ params }: { params: Promise<{ number: string }> }) {
  const { number } = await params;
  const { user, sql } = await clientContext();
  const data = await loadAgreement(sql, user.tenant_id, decodeURIComponent(number), user.counterparty_id);
  if (!data) notFound();
  return (
    <div className="stack">
      <div className="page-head">
        <div><p className="small" style={{ margin: 0 }}><Link href="/agreements">← Соглашения</Link></p>
          <h1>Соглашение {data.agreement.number} <AgreementStateBadge a={data.agreement as never} /></h1></div>
      </div>
      <AgreementView data={data} orderBase="/orders" />
    </div>
  );
}
