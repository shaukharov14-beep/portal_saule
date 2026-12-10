import Link from 'next/link';
import { docLabel, Empty } from '@/components/ui';
import { ACCOUNTING_DOC_KINDS, DOC_KIND } from '@/lib/labels';
import { fmtDate, fmtMoney } from '@/lib/money';
import { clientContext } from '@/lib/portal/context';

export default async function FinanceDocumentsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const { user, sql } = await clientContext();
  const kind = sp.kind && ACCOUNTING_DOC_KINDS.includes(sp.kind) ? sp.kind : '';
  const docs = await sql`
    select d.id, d.kind, d.number, d.doc_date, d.amount, d.currency, d.status, d.file_id,
           o.number as order_number, c.number as contract_number
    from documents d
    left join orders o on o.id = d.order_id
    left join contracts c on c.id = d.contract_id
    where d.tenant_id = ${user.tenant_id} and d.counterparty_id = ${user.counterparty_id} and d.deleted = false
      and d.kind in ${sql(ACCOUNTING_DOC_KINDS)}
      ${kind ? sql`and d.kind = ${kind}` : sql``}
    order by d.doc_date desc nulls last, d.created_at desc limit 300`;
  const kinds = await sql`
    select distinct kind from documents
    where tenant_id = ${user.tenant_id} and counterparty_id = ${user.counterparty_id} and deleted = false
      and kind in ${sql(ACCOUNTING_DOC_KINDS)}`;

  return (
    <div className="stack">
      <p className="muted small" style={{ margin: 0 }}>Счета, накладные, ТТН, ЭСФ, СНТ из 1С. PDF — печатные формы 1С.</p>
      {kinds.length > 1 && (
        <nav className="tabs" style={{ marginBottom: 0 }}>
          <Link href="/finance/documents" aria-current={!kind ? 'page' : undefined}>Все</Link>
          {kinds.map((k) => (
            <Link key={k.kind} href={`/finance/documents?kind=${k.kind}`} aria-current={k.kind === kind ? 'page' : undefined}>{docLabel(k.kind)}</Link>
          ))}
        </nav>
      )}
      <div className="card flush">
        {docs.length === 0 ? <Empty>Документов пока нет.</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Документ</th><th>Дата</th><th className="hide-sm">Заказ</th><th className="hide-sm">Договор</th><th className="num">Сумма</th><th className="num">Файл</th></tr></thead>
            <tbody>
              {docs.map((d) => (
                <tr key={d.id}>
                  <td>{docLabel(d.kind)} № {d.number ?? '—'}{d.status && <> <span className="badge">{d.status}</span></>}</td>
                  <td className="nowrap">{fmtDate(d.doc_date)}</td>
                  <td className="hide-sm">{d.order_number ? <Link href={`/orders/${d.order_number}`}>{d.order_number}</Link> : '—'}</td>
                  <td className="hide-sm muted">{d.contract_number ?? '—'}</td>
                  <td className="num">{d.amount !== null ? fmtMoney(String(d.amount), d.currency) : ''}</td>
                  <td className="num">{d.file_id ? <a href={`/files/${d.file_id}`} target="_blank">PDF</a> : <span className="muted small">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </div>
    </div>
  );
}
