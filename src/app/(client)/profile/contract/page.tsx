import { ContractsTable, SealForm } from '@/components/Contracts';
import { Flash } from '@/components/ui';
import { requireClient } from '@/lib/auth';
import { db } from '@/lib/db';
import { imageDataUri, listDrafts } from '@/lib/portal/contracts';

export default async function ProfileContractPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireClient();
  const sql = db();
  const rows = await listDrafts(sql, user.tenant_id, user.counterparty_id);
  const [p] = await sql`select sign_file_id, stamp_file_id from counterparty_profiles where counterparty_id = ${user.counterparty_id}`;
  const [sign, stamp] = await Promise.all([imageDataUri(sql, user.tenant_id, p?.sign_file_id), imageDataUri(sql, user.tenant_id, p?.stamp_file_id)]);
  const waiting = rows.find((r) => r.status === 'draft');
  return (
    <div className="stack">
      <Flash ok={sp.ok} error={sp.err} />
      {waiting && <div className="alert warn">Договор № {waiting.number} ждёт вашей подписи. <a href={`/contract/${encodeURIComponent(waiting.number)}`}>Открыть</a></div>}
      <section className="card flush">
        <h2>Договоры с фабрикой</h2>
        <p className="muted small" style={{ padding: '0 20px', margin: '6px 0 12px' }}>Менеджер составляет договор из вашей анкеты. Руководитель компании подписывает его здесь, затем подписывает фабрика. Оригинал можно передать с водителем или почтой.</p>
        <ContractsTable rows={rows as never} />
      </section>
      <section className="card">
        <h2>Подпись и печать для документов</h2>
        <SealForm sign={sign} stamp={stamp} disabled={user.client_role === 'owner' ? undefined : 'Подпись и печать загружает руководитель компании (роль «владелец»).'} />
      </section>
    </div>
  );
}
