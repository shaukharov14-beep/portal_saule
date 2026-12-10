import { AgreementsTable } from '@/components/Agreements';
import { clientContext } from '@/lib/portal/context';
import { listAgreements } from '@/lib/portal/agreements';

export default async function AgreementsPage() {
  const { user, sql } = await clientContext();
  const rows = await listAgreements(sql, user.tenant_id, user.counterparty_id);
  return (
    <div className="stack">
      <div className="page-head">
        <div><h1>Соглашения</h1><p className="muted" style={{ margin: 0 }}>Скидки, согласованные с фабрикой. Действуют только в свой период; если на товар несколько скидок — берётся наибольшая, они не суммируются. Учитывается дата заказа.</p></div>
      </div>
      <div className="card flush"><AgreementsTable rows={rows} base="/agreements" /></div>
    </div>
  );
}
