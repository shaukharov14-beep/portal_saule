import { AgreementsTable } from '@/components/Agreements';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { listAgreements } from '@/lib/portal/agreements';

export default async function ManagerAgreementsPage() {
  const user = await requireManager();
  const rows = await listAgreements(db(), user.tenant_id);
  return (
    <div className="stack">
      <div className="page-head">
        <div><h1>Соглашения о скидках</h1><p className="muted" style={{ margin: 0 }}>Все соглашения контрагентов. Создание и согласование на портале — следующий этап.</p></div>
      </div>
      <div className="card flush"><AgreementsTable rows={rows} base="/manager/agreements" showCounterparty /></div>
    </div>
  );
}
