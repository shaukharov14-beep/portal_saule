import Link from 'next/link';
import { ContractsTable, CreateContractForm } from '@/components/Contracts';
import { Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { getFactory, listDrafts } from '@/lib/portal/contracts';

export default async function ContractsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const rows = await listDrafts(sql, user.tenant_id);
  const factory = await getFactory(sql, user.tenant_id);
  const cps = await sql`select id, name from counterparties where tenant_id = ${user.tenant_id} and deleted = false order by name`;
  return (
    <div className="stack">
      <div className="page-head">
        <div><h1>Договоры</h1><p className="muted" style={{ margin: 0 }}>Договор из анкеты клиента: электронная подпись руководителя клиента, затем фабрики; оригинал — отметкой.</p></div>
        <div className="row">
          <a className="btn" href="/manager/contracts/registry.xlsx">Скачать реестр (Excel)</a>
          <Link className="btn" href="/manager/contracts/settings">Шаблон и реквизиты фабрики</Link>
        </div>
      </div>
      <Flash ok={sp.ok} error={sp.err} />
      {!factory?.sign_file_id && <div className="alert warn">Подпись и печать фабрики не загружены — договор будет подписан без картинок подписи и печати. <Link href="/manager/contracts/settings">Загрузить</Link></div>}
      <section className="card flush"><h2>Все договоры</h2><ContractsTable rows={rows as never} showClient /></section>
      <section className="card"><h2>Составить договор</h2><CreateContractForm counterparties={cps as never} /></section>
    </div>
  );
}
