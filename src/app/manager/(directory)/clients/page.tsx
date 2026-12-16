import Link from 'next/link';
import { counterpartyRestore } from '@/app/actions/crm';
import { ConfirmButton } from '@/components/ConfirmButton';
import { Empty, Flash } from '@/components/ui';
import { fmtDateTime } from '@/lib/money';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';

export default async function ClientsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const q = (sp.q ?? '').trim();
  const rows = await db()`
    select cp.id, cp.name, cp.bin, cp.country, cp.guid_1c, cp.onec_error, cp.source,
      (select string_agg(distinct c.currency, ', ') from contracts c where c.counterparty_id = cp.id and c.active) as currencies,
      (select count(*) from contracts c where c.counterparty_id = cp.id and c.active)::int as contracts,
      (select count(*) from profiles p where p.counterparty_id = cp.id and p.active)::int as users,
      (select count(*) from orders o where o.counterparty_id = cp.id and o.status in ('submitted','needs_approval','confirmed','invoiced','shipped'))::int as open_orders,
      exists (select 1 from balances b join contracts c on c.id = b.contract_id where c.counterparty_id = cp.id and b.overdue > 0) as has_overdue
    from counterparties cp
    where cp.tenant_id = ${user.tenant_id} and cp.deleted = false and cp.client_since is not null
      ${q ? db()`and (cp.name ilike ${'%' + q + '%'} or cp.bin ilike ${'%' + q + '%'})` : db()``}
    order by cp.name`;
  // Удалённые вручную (кнопкой «Удалить контрагента» или «Удалить кандидата»); объединённые дубли сюда не попадают.
  const deleted = await db()`
    select cp.id, cp.name, cp.client_since is not null as is_client, x.created_at as deleted_at, p.full_name as deleted_by
    from counterparties cp
    join lateral (
      select a.body, a.created_at, a.created_by from crm_activities a
      where a.counterparty_id = cp.id and a.kind = 'stage' order by a.created_at desc limit 1
    ) x on x.body = 'Контрагент удалён'
    left join profiles p on p.user_id = x.created_by
    where cp.tenant_id = ${user.tenant_id} and cp.deleted
    order by x.created_at desc`;

  return (
    <div className="stack">
      <div className="page-head">
        <div><h1>Контрагенты</h1><p className="muted" style={{ margin: 0 }}>Клиенты фабрики: пришедшие из 1С и подписавшие договор на портале (их 1С забирает через обмен). Кандидаты — в <Link href="/manager/sales?view=board">воронке «Продажи»</Link>.</p></div>
        <form className="row" method="get"><input name="q" defaultValue={q} placeholder="Название или БИН" /><button className="btn">Найти</button></form>
      </div>
      <Flash ok={sp.ok} error={sp.err} />
      <div className="card flush">
        {rows.length === 0 ? <Empty>Клиентов нет — они приходят из 1С или появляются после подписания договора с кандидатом на портале.</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Контрагент</th><th className="hide-sm">Страна</th><th>Договоры</th><th className="num">Пользователи</th><th className="num">Заказы в работе</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link href={`/manager/sales/client/${r.id}/documents`}>{r.name}</Link>
                    {r.has_overdue && <> <span className="badge bad">просрочка</span></>}
                    {!r.guid_1c && (r.onec_error ? <> <span className="badge bad" title={r.onec_error}>1С не создала</span></> : <> <span className="badge warn">ждёт создания в 1С</span></>)}
                    <div className="small muted">{r.bin ? `БИН ${r.bin}` : ''}</div>
                  </td>
                  <td className="hide-sm muted">{r.country ?? '—'}</td>
                  <td>{r.contracts > 0 ? `${r.contracts} · ${r.currencies}` : <span className="muted">нет действующих</span>}</td>
                  <td className="num">{r.users > 0 ? r.users : <span className="badge warn">нет доступа</span>}</td>
                  <td className="num">{r.open_orders}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </div>
      {deleted.length > 0 && (
        <details className="card flush" open={sp.deleted === '1'}>
          <summary style={{ padding: '12px 16px', cursor: 'pointer' }}><strong>Удалённые</strong> <span className="muted">· {deleted.length}</span></summary>
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Контрагент</th><th>Удалён</th><th></th></tr></thead>
            <tbody>
              {deleted.map((r) => (
                <tr key={r.id}>
                  <td>{r.name} <span className="small muted">{r.is_client ? 'клиент' : 'кандидат'}</span></td>
                  <td className="small muted">{fmtDateTime(r.deleted_at)}{r.deleted_by && ` · ${r.deleted_by}`}</td>
                  <td className="num">
                    <form action={counterpartyRestore}>
                      <input type="hidden" name="id" value={r.id} />
                      <ConfirmButton className="btn small" title="Восстановить контрагента?" message={`«${r.name}» вернётся в воронку и справочник.`} confirmLabel="Восстановить">Восстановить</ConfirmButton>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </details>
      )}
    </div>
  );
}
