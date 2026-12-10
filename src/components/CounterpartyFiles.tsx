import { Empty } from '@/components/ui';
import { UPLOAD_ACCEPT } from '@/lib/files';
import { FILE_CATEGORY } from '@/lib/labels';
import { fmtDate } from '@/lib/money';

type Row = {
  id: string; category: string; title: string; doc_number: string | null; doc_date: string | Date | null;
  created_at: string | Date; file_id: string; uploaded_by: string | null; file_name: string; size_bytes: number;
  uploaded_by_name: string | null; uploaded_by_role: string | null;
};

const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} МБ` : `${Math.max(1, Math.round(n / 1024))} КБ`);

/** Таблица файлов контрагента. canDelete решает, показывать ли кнопку удаления у строки. */
export function FilesTable({ files, back, hidden, removeAction, canDelete }: {
  files: Row[];
  back: string;
  hidden?: Record<string, string>;
  removeAction: (form: FormData) => Promise<void>;
  canDelete: (row: Row) => boolean;
}) {
  if (files.length === 0) return <Empty>Файлов пока нет.</Empty>;
  return (
    <div className="table-wrap"><table className="data">
      <thead><tr><th>Документ</th><th className="hide-sm">Тип</th><th className="nowrap">Дата</th><th className="hide-sm">Загрузил</th><th className="num">Файл</th><th></th></tr></thead>
      <tbody>
        {files.map((f) => (
          <tr key={f.id}>
            <td>{f.title}{f.doc_number && <span className="muted"> № {f.doc_number}</span>}</td>
            <td className="hide-sm"><span className={`badge ${f.category === 'contract' ? 'accent' : f.category === 'supplement' ? 'info' : ''}`}>{FILE_CATEGORY[f.category] ?? f.category}</span></td>
            <td className="nowrap">{f.doc_date ? fmtDate(f.doc_date as never) : <span className="muted small">—</span>}</td>
            <td className="hide-sm small muted">{f.uploaded_by_role && f.uploaded_by_role !== 'client' ? 'КФ «Сауле»' : (f.uploaded_by_name ?? '—')}<div>{fmtDate(f.created_at as never)}</div></td>
            <td className="num nowrap"><a href={`/files/${f.file_id}`} target="_blank" title={f.file_name}>Открыть</a><div className="small muted">{kb(f.size_bytes)}</div></td>
            <td className="num">
              {canDelete(f) && (
                <form action={removeAction}>
                  <input type="hidden" name="id" value={f.id} />
                  <input type="hidden" name="back" value={back} />
                  {hidden && Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
                  <button className="btn small danger" title="Удалить из списка">Удалить</button>
                </form>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table></div>
  );
}

export function UploadForm({ action, back, hidden }: {
  action: (form: FormData) => Promise<void>;
  back: string;
  hidden?: Record<string, string>;
}) {
  return (
    <form action={action} className="stack" style={{ gap: 10, padding: 20, borderTop: '1px solid var(--line)' }}>
      <strong>Загрузить документ</strong>
      <input type="hidden" name="back" value={back} />
      {hidden && Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <div className="form-grid">
        <label className="field">Тип
          <select name="category" defaultValue="contract">
            {Object.entries(FILE_CATEGORY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label className="field">Название<input name="title" placeholder="Договор поставки" maxLength={200} /></label>
        <label className="field">Номер<input name="doc_number" maxLength={100} /></label>
        <label className="field">Дата документа<input name="doc_date" type="date" /></label>
      </div>
      <label className="field">Файл (PDF, JPG, PNG, Word, Excel — до 4 МБ)
        <input name="file" type="file" accept={UPLOAD_ACCEPT} required />
      </label>
      <div><button className="btn primary">Загрузить</button></div>
    </form>
  );
}
