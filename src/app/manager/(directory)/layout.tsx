import { NavTabs } from '@/components/NavLinks';

/** Блок «Справочники»: контрагенты, сотрудники, товары (ассортимент, цены, упаковка), себестоимость, журнал изменений. */
export default function DirectoryLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="stack">
      <NavTabs nested items={[
        { href: '/manager/clients', label: 'Контрагенты' },
        { href: '/manager/team', label: 'Сотрудники' },
        { href: '/manager/contracts', label: 'Договоры' },
        { href: '/manager/products', label: 'Товары' },
        { href: '/manager/costs', label: 'Себестоимость' },
        { href: '/manager/history', label: 'Журнал изменений' },
      ]} />
      <div>{children}</div>
    </div>
  );
}
