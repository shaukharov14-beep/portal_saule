'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

const under = (path: string, href: string) => path === href || path.startsWith(href + '/');

/** Главное меню. match — разделы, при которых пункт подсвечен (блок меню объединяет несколько страниц). */
export function NavLinks({ items }: { items: { href: string; label: string; count?: number; match?: string[] }[] }) {
  const path = usePathname();
  return (
    <nav className="nav">
      {items.map((i) => {
        const root = i.href === '/' || i.href === '/manager';
        const active = root ? path === i.href : (i.match ?? [i.href]).some((m) => under(path, m));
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

/**
 * Вкладки внутри раздела: активна точно совпадающая, а с nested — и вложенные страницы.
 * match у вкладки — дополнительные разделы (с вложенными), при которых она подсвечена.
 */
export function NavTabs({ items, nested = false }: { items: { href: string; label: string; match?: string[] }[]; nested?: boolean }) {
  const path = usePathname();
  return (
    <nav className="tabs" style={{ marginBottom: 0 }}>
      {items.map((i) => (
        <Link key={i.href} href={i.href} aria-current={((nested ? under(path, i.href) : path === i.href) || (i.match ?? []).some((m) => under(path, m))) ? 'page' : undefined}>{i.label}</Link>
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
      <h1>Договор ещё не действует</h1>
      <p className="muted">Каталог и заказы откроются, когда договор с КФ «Сауле» будет подписан и заведён в учёт фабрики.
        Пока заполните <Link href="/profile">реквизиты компании</Link> и <Link href="/profile/business">анкету «О бизнесе»</Link>, загрузите подпись и печать и подпишите договор в разделе <Link href="/profile/contract">«Договор»</Link>, когда менеджер его подготовит.</p>
    </div>
  );
}

/** Переключатель подразделов (сегменты). exact — пункт активен только на своём адресе, иначе и на вложенных. */
export function NavSeg({ items, label }: { items: { href: string; label: string; exact?: boolean }[]; label: string }) {
  const path = usePathname();
  return (
    <nav className="seg" aria-label={label}>
      {items.map((i) => (
        <Link key={i.href} href={i.href} aria-current={(i.exact ? path === i.href : under(path, i.href)) ? 'page' : undefined}>{i.label}</Link>
      ))}
    </nav>
  );
}
