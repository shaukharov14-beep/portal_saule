import Link from 'next/link';
import { Empty } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';

export default async function ClientsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const q = (sp.q ?? '').trim();
  const rows = await db()`
    select cp.id, cp.name, cp.bin, cp.country,
      (select string_agg(distinct c.currency, ', ') from contracts c where c.counterparty_id = cp.id and c.active) as currencies,
      (select count(*) from contracts c where c.counterparty_id = cp.id and c.active)::int as contracts,
      (select count(*) from profiles p where p.counterparty_id = cp.id and p.active)::int as users,
      (select count(*) from orders o where o.counterparty_id = cp.id and o.status in ('submitted','needs_approval','confirmed','invoiced','shipped'))::int as open_orders,
      exists (select 1 from balances b join contracts c on c.id = b.contract_id where c.counterparty_id = cp.id and b.overdue > 0) as has_overdue
    from counterparties cp
    where cp.tenant_id = ${user.tenant_id} and cp.deleted = false
      ${q ? db()`and (cp.name ilike ${'%' + q + '%'} or cp.bin ilike ${'%' + q + '%'})` : db()``}
    order by cp.name`;

  return (
    <div className="stack">
      <div className="page-head">
        <div><h1>Контрагенты</h1><p className="muted" style={{ margin: 0 }}>Справочник приходит из 1С. Здесь выдаётся доступ к порталу.</p></div>
        <form className="row" method="get"><input name="q" defaultValue={q} placeholder="Название или БИН" /><button className="btn">Найти</button></form>
      </div>
      <div className="card flush">
        {rows.length === 0 ? <Empty>Контрагентов нет — они появятся после первого обмена с 1С.</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Контрагент</th><th className="hide-sm">Страна</th><th>Договоры</th><th className="num">Пользователи</th><th className="num">Заказы в работе</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link href={`/manager/clients/${r.id}`}>{r.name}</Link>
                    {r.has_overdue && <> <span className="badge bad">просрочка</span></>}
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
    </div>
  );
}
