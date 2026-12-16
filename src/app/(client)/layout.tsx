import { logout } from '@/app/actions/auth';
import { chooseContract } from '@/app/actions/client';
import { ContractGate, NavLinks } from '@/components/NavLinks';
import { Brand } from '@/components/ui';
import { OnboardingChecklist } from '@/components/Onboarding';
import { clientContext } from '@/lib/portal/context';

export default async function ClientLayout({ children }: { children: React.ReactNode }) {
  const { user, sql, contracts, contract } = await clientContext();
  const [cart] = contract
    ? await sql`select count(*)::int as n from cart_items where user_id = ${user.user_id} and contract_id = ${contract.id}`
    : [{ n: 0 }];

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <a href="/"><Brand subtitle="Портал контрагентов" /></a>
          <NavLinks items={[
            { href: '/', label: 'Главная' },
            { href: '/catalog', label: 'Каталог' },
            { href: '/cart', label: 'Корзина', count: cart.n },
            { href: '/orders', label: 'Заказы' },
            { href: '/plan', label: 'Наш план' },
            { href: '/agreements', label: 'Соглашения' },
            { href: '/finance', label: 'Финансы' },
          ]} />
          {contracts.length > 1 && contract && (
            <form action={chooseContract} className="row" style={{ gap: 6 }}>
              <select name="contract_id" defaultValue={contract.id} aria-label="Договор">
                {contracts.map((c) => (
                  <option key={c.id} value={c.id}>Договор {c.number} · {c.currency}</option>
                ))}
              </select>
              <button className="btn small">Выбрать</button>
            </form>
          )}
          <div className="userbox">
            <a href="/profile" className="userbox-name" title="Профиль">
              <strong>{user.counterparty_name}</strong>
              {user.full_name}
            </a>
            <a href="/profile" className="btn small">Профиль</a>
            <form action={logout}><button className="btn small">Выйти</button></form>
          </div>
        </div>
      </header>
      <main className="page">
        <ContractGate hasContract={!!contract} gate={contract ? null : <OnboardingChecklist sql={sql} user={user} />}>{children}</ContractGate>
      </main>
    </>
  );
}
