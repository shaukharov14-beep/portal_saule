import { logout } from '@/app/actions/auth';
import { NavLinks } from '@/components/NavLinks';
import { Brand } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { exchangeConnected } from '@/lib/portal/manual';
import { ROLE } from '@/lib/labels';

export default async function ManagerLayout({ children }: { children: React.ReactNode }) {
  const user = await requireManager();
  const [c] = await db()`
    select count(*) filter (where status in ('submitted','needs_approval'))::int as waiting,
           count(*) filter (where exchange_error_code is not null and status = 'confirmed')::int
           + (select count(*)::int from counterparties where tenant_id = ${user.tenant_id} and onec_error is not null and guid_1c is null and not deleted) as errors,
           count(*) filter (where status = 'confirmed' and invoice_guid_1c is null)::int as to_invoice
    from orders where tenant_id = ${user.tenant_id}`;
  // Пока 1С не обращается к порталу, кнопка ведёт на ручной обмен и считает заказы, которые ждут счёта.
  const connected = await exchangeConnected(db(), user.tenant_id);
  const [mk] = await db()`
    select (select count(*)::int from agreements where tenant_id = ${user.tenant_id}
              and status in ('sent', 'counter') and factory_accepted_at is null)
         + (select count(*)::int from agreement_reports where tenant_id = ${user.tenant_id} and status = 'submitted') as n`;
  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <a href="/manager"><Brand subtitle="Рабочее место менеджера" /></a>
          <NavLinks items={[
            { href: '/manager', label: 'Дашборд' },
            { href: '/manager/sales', label: 'Продажи', count: c.waiting, match: ['/manager/sales', '/manager/orders'] },
            { href: '/manager/agreements', label: 'Маркетинг', count: mk.n, match: ['/manager/agreements', '/manager/marketing'] },
            { href: '/manager/finance', label: 'Финансы' },
            { href: '/manager/reports', label: 'Отчёты' },
            { href: '/manager/clients', label: 'Справочники', match: ['/manager/clients', '/manager/team', '/manager/contracts', '/manager/products', '/manager/costs', '/manager/history'] },
          ]} />
          <div className="userbox">
            <a href="/manager/profile" className="userbox-name" title="Личный кабинет">
              <strong>{user.full_name}</strong>
              <span className="userbox-role">{ROLE[user.role]}</span>
              <span className="userbox-short">Профиль</span>
            </a>
            {connected ? (
              <a href="/manager/exchange" className={`btn small ${c.errors ? 'alert' : ''}`} title="Журнал обмена с 1С">
                Обмен с 1С{c.errors ? <span className="count">{c.errors}</span> : null}
              </a>
            ) : (
              <a href="/manager/manual" className="btn small" title="Ручной обмен с 1С: счета, отгрузки, оплаты, сальдо">
                1С вручную{c.to_invoice ? <span className="count">{c.to_invoice}</span> : null}
              </a>
            )}
            <form action={logout}><button className="btn small">Выйти</button></form>
          </div>
        </div>
      </header>
      <main className="page">{children}</main>
    </>
  );
}
