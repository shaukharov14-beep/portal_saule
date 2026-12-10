import { NavTabs } from '@/components/NavLinks';

/** Блок «Справочники»: контрагенты и сотрудники. Адреса страниц прежние (/manager/clients, /manager/team). */
export default function DirectoryLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="stack">
      <NavTabs nested items={[
        { href: '/manager/clients', label: 'Контрагенты' },
        { href: '/manager/team', label: 'Сотрудники' },
      ]} />
      <div>{children}</div>
    </div>
  );
}
