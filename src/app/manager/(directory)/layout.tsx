import { NavTabs } from '@/components/NavLinks';

/** Блок «Справочники»: контрагенты, сотрудники, товары (ассортимент, цены, упаковка), себестоимость, история продаж. */
export default function DirectoryLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="stack">
      <NavTabs nested items={[
        { href: '/manager/clients', label: 'Контрагенты' },
        { href: '/manager/team', label: 'Сотрудники' },
        { href: '/manager/contracts', label: 'Договоры' },
        { href: '/manager/products', label: 'Товары' },
        { href: '/manager/costs', label: 'Себестоимость' },
        { href: '/manager/history', label: 'История продаж и план' },
      ]} />
      <div>{children}</div>
    </div>
  );
}
