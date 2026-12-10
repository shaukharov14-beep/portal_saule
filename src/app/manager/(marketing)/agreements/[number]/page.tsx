import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AgreementStateBadge, AgreementView } from '@/components/Agreements';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { loadAgreement } from '@/lib/portal/agreements';

export default async function ManagerAgreementPage({ params }: { params: Promise<{ number: string }> }) {
  const { number } = await params;
  const user = await requireManager();
  const data = await loadAgreement(db(), user.tenant_id, decodeURIComponent(number));
  if (!data) notFound();
  const a = data.agreement;
  return (
    <div className="stack">
      <div className="page-head">
        <div><p className="small" style={{ margin: 0 }}><Link href="/manager/agreements">← Соглашения</Link></p>
          <h1>Соглашение {a.number} <AgreementStateBadge a={a as never} /></h1>
          <p className="muted" style={{ margin: 0 }}><Link href={`/manager/clients/${a.counterparty_id}`}>{a.counterparty_name}</Link></p></div>
      </div>
      <AgreementView data={data} orderBase="/manager/orders" />
    </div>
  );
}
