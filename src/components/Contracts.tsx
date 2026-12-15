import Link from 'next/link';
import { contractCreate, counterpartySeal } from '@/app/actions/contracts';
import { Empty } from '@/components/ui';
import { readTerms, termsShort } from '@/lib/portal/terms';
import { fmtDate } from '@/lib/money';
import { CONTRACT_STATUS } from '@/lib/portal/contracts';
import { ContractTermsFields } from '@/components/ContractTermsFields';

type Row = Record<string, any>;

export function ContractsTable({ rows, showClient }: { rows: Row[]; showClient?: boolean }) {
  if (rows.length === 0) return <Empty>Договоров на портале пока нет.</Empty>;
  return (
    <div className="table-wrap"><table className="data">
      <thead><tr><th>Номер</th>{showClient && <th>Контрагент</th>}<th>Состояние</th><th className="hide-sm">Составлен</th><th className="hide-sm">Подписан</th><th className="hide-sm">Оригинал</th></tr></thead>
      <tbody>
        {rows.map((r) => {
          const st = CONTRACT_STATUS[r.status];
          return (
            <tr key={r.number}>
              <td><Link href={`/contract/${encodeURIComponent(r.number)}`}>{r.number}</Link><div className="small muted">{r.title}</div>
                {readTerms(r.terms) && <div className="small muted">{termsShort(readTerms(r.terms)!)}</div>}</td>
              {showClient && <td><Link href={`/manager/sales/client/${r.counterparty_id}/documents`}>{r.counterparty_name}</Link></td>}
              <td><span className={`badge ${st.tone === 'muted' ? '' : st.tone}`}>{st.label}</span>
                {r.status === 'signed' && (r.channel_id
                  ? <div className="small muted">тип цен {r.channel_code}{r.price_set === 'manual' ? ' (вручную)' : ''}</div>
                  : readTerms(r.terms) && <div><span className="badge warn">назначить тип цен</span></div>)}</td>
              <td className="hide-sm nowrap">{fmtDate(r.created_at)}</td>
              <td className="hide-sm nowrap">{r.factory_signed_at ? fmtDate(r.factory_signed_at) : '—'}</td>
              <td className="hide-sm nowrap">{r.original_received_at ? fmtDate(r.original_received_at) : '—'}</td>
            </tr>
          );
        })}
      </tbody>
    </table></div>
  );
}

/** Форма составления договора: тип и условия работы; реквизиты — из анкеты клиента. */
export function CreateContractForm({ counterparties, counterpartyId }: { counterparties?: Row[]; counterpartyId?: string }) {
  return (
    <form action={contractCreate} className="stack" style={{ gap: 10 }}>
      {counterpartyId ? <input type="hidden" name="counterparty_id" value={counterpartyId} /> : (
        <>
          <input type="hidden" name="back" value="list" />
          <label className="field">Контрагент
            <select name="counterparty_id" required defaultValue="">
              <option value="" disabled>Выберите…</option>
              {counterparties?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
        </>
      )}
      <ContractTermsFields />
      <div><button className="btn primary">Составить договор</button></div>
      <p className="small muted" style={{ margin: 0 }}>
        Реквизиты подставляются из анкеты клиента и реквизитов фабрики, условия — в текст договора. Дальше договор подписывает руководитель клиента,
        затем фабрика. После подписания портал по условиям сам назначает тип цен (канал) и открывает клиенту каталог;
        если подходящего канала нет — тип цен назначает менеджер.
      </p>
    </form>
  );
}

/** Подпись и печать: картинки PNG/JPG, предпросмотр. */
export function SealForm({ sign, stamp, counterpartyId, disabled }: { sign: string | null; stamp: string | null; counterpartyId?: string; disabled?: string }) {
  return (
    <form action={counterpartySeal} className="stack" style={{ gap: 12 }}>
      {counterpartyId && <input type="hidden" name="counterparty_id" value={counterpartyId} />}
      <div className="grid-2">
        {([['sign', 'Подпись руководителя', sign], ['stamp', 'Печать', stamp]] as const).map(([key, label, src]) => (
          <div key={key} className="stack" style={{ gap: 6 }}>
            <strong className="small">{label}</strong>
            <div className="seal-preview">{src ? <img src={src} alt={label} /> : <span className="muted small">не загружена</span>}</div>
            <input type="file" name={key} accept=".png,.jpg,.jpeg" disabled={!!disabled} />
            {src && <label className="small row" style={{ gap: 6 }}><input type="checkbox" name={`remove_${key}`} value="1" disabled={!!disabled} /> удалить</label>}
          </div>
        ))}
      </div>
      {disabled ? <p className="small muted" style={{ margin: 0 }}>{disabled}</p> : <div><button className="btn">Сохранить</button></div>}
      <p className="small muted" style={{ margin: 0 }}>PNG с прозрачным фоном выглядит лучше всего: отсканируйте подпись и печать на белом листе и уберите фон. До 4 МБ.</p>
    </form>
  );
}
