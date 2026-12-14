import { Empty } from '@/components/ui';
import { UPLOAD_ACCEPT } from '@/lib/files';
import { fmtDateTime } from '@/lib/money';
import { ORDER_FILE_CATEGORY, type OrderFile, type Readiness } from '@/lib/portal/orderflow';

const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} МБ` : `${Math.max(1, Math.round(n / 1024))} КБ`);
const MARK = { ok: '✓', wait: '…', bad: '!' } as const;
const TONE = { ok: 'ok', wait: 'warn', bad: 'bad' } as const;

/** «Зелёное сальдо»: можно ли отгружать заказ на дату готовности. */
export function ReadinessCard({ ready, forManager, approve }: {
  ready: Readiness;
  forManager?: boolean;
  approve?: React.ReactNode;   // кнопки согласования ПП (менеджер)
}) {
  return (
    <section className="card stack" style={{ gap: 10 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 style={{ margin: 0 }}>Готовность к отгрузке</h2>
        <span className={`badge ${ready.green ? 'ok' : 'warn'}`}>{ready.green ? 'Сальдо зелёное — можно отгружать' : 'Отгрузка пока невозможна'}</span>
      </div>
      <ul className="checks">
        {ready.checks.map((c) => (
          <li key={c.key}>
            <span className={`badge ${TONE[c.state]}`} aria-hidden>{MARK[c.state]}</span>
            <div><strong>{c.label}</strong><div className="small muted">{c.note}</div></div>
          </li>
        ))}
      </ul>
      {!ready.green && !forManager && (
        <p className="small muted" style={{ margin: 0 }}>
          {ready.prepay
            ? 'По условиям договора — предоплата. Если оплата в пути, приложите платёжное поручение ниже: менеджер и бухгалтер завода могут согласовать отгрузку до поступления денег.'
            : 'Условия отгрузки — из договора и сальдо 1С. Вопросы — вашему менеджеру.'}
        </p>
      )}
      {approve}
    </section>
  );
}

/** Файлы к заказу: доверенность, платёжное поручение, акт претензии. */
export function OrderFilesCard({ files, number, selfId, isManager, upload, remove }: {
  files: OrderFile[];
  number: string;
  selfId: string;
  isManager: boolean;
  upload?: (form: FormData) => Promise<void>;   // нет — только просмотр (фабрика файлы не прикладывает)
  remove: (form: FormData) => Promise<void>;
}) {
  return (
    <section className="card flush">
      <h2>Файлы к заказу</h2>
      {files.length === 0 ? <Empty>{upload ? 'Файлов нет. Сюда прикладывают доверенность на водителя, платёжное поручение, акт претензии.' : 'Клиент ещё ничего не приложил: доверенность на водителя, платёжное поручение, акт претензии появятся здесь.'}</Empty> : (
        <div className="table-wrap"><table className="data"><tbody>
          {files.map((f) => (
            <tr key={f.id}>
              <td><span className={`badge ${f.category === 'claim' ? 'bad' : f.category === 'payment_order' ? 'accent' : 'info'}`}>{ORDER_FILE_CATEGORY[f.category] ?? f.category}</span>
                {f.note && <div className="small">{f.note}</div>}</td>
              <td className="small muted hide-sm">{f.uploaded_by_role && f.uploaded_by_role !== 'client' ? 'КФ «Сауле»' : (f.uploaded_by_name ?? '—')}<div>{fmtDateTime(f.created_at as never)}</div></td>
              <td className="num nowrap"><a href={`/files/${f.file_id}`} target="_blank" title={f.file_name}>Открыть</a><div className="small muted">{kb(f.size_bytes)}</div></td>
              <td className="num">
                {(isManager || f.uploaded_by === selfId) && (
                  <form action={remove}>
                    <input type="hidden" name="number" value={number} />
                    <input type="hidden" name="id" value={f.id} />
                    <button className="btn small danger">Удалить</button>
                  </form>
                )}
              </td>
            </tr>
          ))}
        </tbody></table></div>
      )}
      {upload && <form action={upload} className="stack" style={{ gap: 10, padding: 20, borderTop: '1px solid var(--line)' }}>
        <input type="hidden" name="number" value={number} />
        <div className="form-grid">
          <label className="field">Документ
            <select name="category" defaultValue="payment_order">
              {Object.entries(ORDER_FILE_CATEGORY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label className="field">Примечание<input name="note" maxLength={300} placeholder="например: водитель Иванов, а/м 123ABC02" /></label>
        </div>
        <label className="field">Файл (PDF, JPG, PNG, Word, Excel — до 4 МБ)
          <input name="file" type="file" accept={UPLOAD_ACCEPT} required />
        </label>
        <div><button className="btn">Приложить</button></div>
      </form>}
    </section>
  );
}
