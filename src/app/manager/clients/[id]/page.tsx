import Link from 'next/link';
import { notFound } from 'next/navigation';
import { createUser } from '@/app/actions/manager';
import { UsersTable } from '@/components/UsersTable';
import { Empty, Flash, OrderBadge } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtDate, fmtDateTime, fmtMoney } from '@/lib/money';

export default async function ClientCard({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const user = await requireManager();
  const sql = db();
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [cp] = await sql`select * from counterparties where id = ${id} and tenant_id = ${user.tenant_id}`;
  if (!cp) notFound();
  const contracts = await sql`
    select c.*, pt.name as price_type_name, b.debt, b.overdue, b.advance, b.as_of
    from contracts c
    left join price_types pt on pt.id = c.price_type_id
    left join balances b on b.contract_id = c.id
    where c.counterparty_id = ${id} order by c.active desc, c.contract_date desc nulls last`;
  const users = await sql`
    select p.user_id, p.full_name, p.email, p.phone, p.role, p.client_role, p.active,
           (select max(last_seen_at) from sessions s where s.user_id = p.user_id) as last_seen
    from profiles p where p.counterparty_id = ${id} order by p.active desc, p.full_name`;
  const orders = await sql`
    select number, order_date, status, total, currency from orders
    where counterparty_id = ${id} order by created_at desc limit 10`;
  const back = `/manager/clients/${id}`;

  return (
    <div className="stack">
      <div><Link href="/manager/clients" className="small">← Контрагенты</Link></div>
      <div className="page-head">
        <div>
          <h1>{cp.name}</h1>
          <p className="muted" style={{ margin: 0 }}>{[cp.bin && `БИН ${cp.bin}`, cp.country].filter(Boolean).join(' · ') || '—'}</p>
        </div>
      </div>
      <Flash ok={sp.ok} error={sp.err} />

      <section className="card flush">
        <h2>Договоры и взаиморасчёты</h2>
        {contracts.length === 0 ? <Empty>Договоров нет — без договора контрагент не видит каталог.</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Договор</th><th className="hide-sm">Тип цен</th><th className="num">Лимит</th><th className="num">Долг</th><th className="num">Просрочено</th><th className="hide-sm">Сальдо на</th></tr></thead>
            <tbody>
              {contracts.map((c) => (
                <tr key={c.id} style={c.active ? undefined : { opacity: .55 }}>
                  <td>{c.number}{!c.active && <> <span className="badge">не действует</span></>}<div className="small muted">{c.currency} · от {fmtDate(c.contract_date)} · отсрочка {c.payment_delay_days} дн.{c.incoterms && ` · ${c.incoterms}`}</div></td>
                  <td className="hide-sm">{c.price_type_name ?? <span className="badge warn">не задан</span>}</td>
                  <td className="num">{c.credit_limit ? fmtMoney(String(c.credit_limit), c.currency) : '—'}</td>
                  <td className="num">{c.debt !== null ? fmtMoney(String(c.debt), c.currency) : '—'}</td>
                  <td className="num" style={Number(c.overdue) > 0 ? { color: 'var(--bad)', fontWeight: 600 } : undefined}>{c.overdue !== null ? fmtMoney(String(c.overdue), c.currency) : '—'}</td>
                  <td className="hide-sm small muted">{c.as_of ? fmtDateTime(c.as_of) : 'нет данных'}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>

      <div className="grid-2">
        <section className="card flush">
          <h2>Доступ к порталу</h2>
          <UsersTable users={users as never} back={back} canEdit selfId={user.user_id} />
          <form action={createUser} className="stack" style={{ gap: 10, padding: 20, borderTop: '1px solid var(--line)' }}>
            <strong>Добавить сотрудника контрагента</strong>
            <input type="hidden" name="counterparty_id" value={id} />
            <div className="form-grid">
              <label className="field">ФИО<input name="full_name" required /></label>
              <label className="field">Email (для входа)<input name="email" type="email" required /></label>
              <label className="field">Телефон<input name="phone" type="tel" /></label>
              <label className="field">Роль
                <select name="client_role" defaultValue="buyer">
                  <option value="buyer">Закупщик</option>
                  <option value="owner">Руководитель</option>
                  <option value="accountant">Бухгалтер</option>
                </select>
              </label>
            </div>
            <div><button className="btn primary">Добавить</button></div>
          </form>
        </section>
        <section className="card flush">
          <h2>Последние заказы</h2>
          {orders.length === 0 ? <Empty>Заказов нет.</Empty> : (
            <div className="table-wrap"><table className="data"><tbody>
              {orders.map((o) => (
                <tr key={o.number}>
                  <td><Link href={`/manager/orders/${o.number}`}>{o.number}</Link><div className="small muted">{fmtDate(o.order_date)}</div></td>
                  <td><OrderBadge status={o.status} /></td>
                  <td className="num">{fmtMoney(String(o.total), o.currency)}</td>
                </tr>
              ))}
            </tbody></table></div>
          )}
        </section>
      </div>
    </div>
  );
}
