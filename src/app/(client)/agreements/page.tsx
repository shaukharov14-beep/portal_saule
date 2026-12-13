import Link from 'next/link';
import { AgreementsTable } from '@/components/Agreements';
import { Flash } from '@/components/ui';
import { clientContext } from '@/lib/portal/context';
import { listAgreements } from '@/lib/portal/agreements';

export default async function AgreementsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const { user, sql } = await clientContext();
  const rows = await listAgreements(sql, user.tenant_id, user.counterparty_id);
  const waiting = rows.filter((a) => ['sent', 'counter'].includes(a.status) && !a.client_accepted_at).length;
  return (
    <div className="stack">
      <div className="page-head">
        <div><h1>Соглашения</h1><p className="muted" style={{ margin: 0 }}>Скидки, спеццены и маркетинговые программы с фабрикой. Действуют после согласования обеими сторонами и только в свой период. Если на товар несколько скидок — берётся наибольшая выгода, они не суммируются; учитывается дата заказа.</p></div>
        <Link href="/agreements/new" className="btn primary">Предложить соглашение</Link>
      </div>
      <Flash ok={sp.ok} error={sp.err} />
      {waiting > 0 && <div className="alert warn">Ждут вашего решения: {waiting}.</div>}
      <div className="card flush"><AgreementsTable rows={rows} base="/agreements" /></div>
    </div>
  );
}
