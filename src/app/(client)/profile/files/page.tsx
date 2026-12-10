import { removeMyFile, uploadMyFile } from '@/app/actions/profile';
import { FilesTable, UploadForm } from '@/components/CounterpartyFiles';
import { Flash } from '@/components/ui';
import { requireClient } from '@/lib/auth';
import { db } from '@/lib/db';
import { listCounterpartyFiles } from '@/lib/portal/profile';

export default async function FilesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireClient();
  const files = await listCounterpartyFiles(db(), user.tenant_id, user.counterparty_id);

  return (
    <div className="stack">
      <Flash ok={sp.ok} error={sp.err} />
      <section className="card flush">
        <h2>Договоры и доп. соглашения</h2>
        <p className="muted small" style={{ padding: '0 20px', margin: '6px 0 12px' }}>Подписанные документы по сотрудничеству. Их видите вы и менеджеры КФ «Сауле». Счета, накладные и ЭСФ — в разделе «Документы».</p>
        <FilesTable files={files as never} back="/profile/files" removeAction={removeMyFile}
          canDelete={(f) => f.uploaded_by === user.user_id} />
        <UploadForm action={uploadMyFile} back="/profile/files" />
      </section>
    </div>
  );
}
