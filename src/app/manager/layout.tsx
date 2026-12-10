import { logout } from '@/app/actions/auth';
import { NavLinks } from '@/components/NavLinks';
import { Brand } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { ROLE } from '@/lib/labels';

export default async function ManagerLayout({ children }: { children: React.ReactNode }) {
  const user = await requireManager();
  const [c] = await db()`
    select count(*) filter (where status in ('submitted','needs_approval'))::int as waiting,
           count(*) filter (where exchange_error_code is not null and status = 'confirmed')::int as errors
    from orders where tenant_id = ${user.tenant_id}`;
  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <a href="/manager"><Brand subtitle="Рабочее место менеджера" /></a>
          <NavLinks items={[
            { href: '/manager', label: 'Сводка' },
            { href: '/manager/orders', label: 'Заказы', count: c.waiting },
            { href: '/manager/exchange', label: 'Обмен с 1С', count: c.errors },
            { href: '/manager/clients', label: 'Контрагенты' },
            { href: '/manager/agreements', label: 'Соглашения' },
            { href: '/manager/team', label: 'Сотрудники' },
          ]} />
          <div className="userbox">
            <div><strong>{user.full_name}</strong>{ROLE[user.role]}</div>
            <form action={logout}><button className="btn small">Выйти</button></form>
          </div>
        </div>
      </header>
      <main className="page">{children}</main>
    </>
  );
}
