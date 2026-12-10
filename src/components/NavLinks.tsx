'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

export function NavLinks({ items }: { items: { href: string; label: string; count?: number }[] }) {
  const path = usePathname();
  return (
    <nav className="nav">
      {items.map((i) => {
        const root = i.href === '/' || i.href === '/manager';
        const active = root ? path === i.href : path === i.href || path.startsWith(i.href + '/');
        return (
          <Link key={i.href} href={i.href} aria-current={active ? 'page' : undefined}>
            {i.label}
            {i.count ? <span className="count">{i.count}</span> : null}
          </Link>
        );
      })}
    </nav>
  );
}

/** Вкладки внутри раздела: активна только точно совпадающая. */
export function NavTabs({ items }: { items: { href: string; label: string }[] }) {
  const path = usePathname();
  return (
    <nav className="tabs" style={{ marginBottom: 0 }}>
      {items.map((i) => (
        <Link key={i.href} href={i.href} aria-current={path === i.href ? 'page' : undefined}>{i.label}</Link>
      ))}
    </nav>
  );
}

/** Без действующего договора закрыто всё, кроме профиля. */
export function ContractGate({ hasContract, children }: { hasContract: boolean; children: React.ReactNode }) {
  const path = usePathname();
  if (hasContract || path === '/profile' || path.startsWith('/profile/')) return <>{children}</>;
  return (
    <div className="card">
      <h1>Нет действующих договоров</h1>
      <p className="muted">Каталог и заказы откроются, когда в 1С будет действующий договор с вашей компанией. Обратитесь к вашему менеджеру. Пока можно заполнить <Link href="/profile">профиль компании</Link>.</p>
    </div>
  );
}
