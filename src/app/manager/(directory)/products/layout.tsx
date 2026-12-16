import { NavSeg } from '@/components/NavLinks';

/** «Товары»: цены по каналам, каналы и расчёт цены, упаковка и новинки, обязательный ассортимент. Только для сотрудников фабрики. */
export default function ProductsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="stack">
      <NavSeg label="Раздел товаров" items={[
        { href: '/manager/products', label: 'Ассортимент и цены', exact: true },
        { href: '/manager/products/channels', label: 'Каналы и расчёт цены' },
        { href: '/manager/products/packaging', label: 'Упаковка и новинки' },
        { href: '/manager/products/msl', label: 'Обязательный ассортимент' },
      ]} />
      <div>{children}</div>
    </div>
  );
}
