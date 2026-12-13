import { NavTabs } from '@/components/NavLinks';

export default function ProfileLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="stack">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div><h1>Профиль</h1><p className="muted" style={{ margin: 0 }}>Анкета компании и бизнеса, ваши контакты и документы по сотрудничеству.</p></div>
      </div>
      <NavTabs items={[
        { href: '/profile', label: 'Анкета компании' },
        { href: '/profile/business', label: 'О бизнесе' },
        { href: '/profile/me', label: 'Мои контакты' },
        { href: '/profile/contract', label: 'Договор' },
        { href: '/profile/files', label: 'Файлы' },
      ]} />
      {children}
    </div>
  );
}
