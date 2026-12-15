import { NavSeg } from '@/components/NavLinks';

/** «Товары»: цены по каналам, каналы и расчёт цены, упаковка и новинки. Только для сотрудников фабрики. */
export default function ProductsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="stack">
      <NavSeg label="Раздел товаров" items={[
        { href: '/manager/products', label: 'Ассортимент и цены', exact: true },
        { href: '/manager/products/match', label: 'Сверка с отчётом 1С' },
        { href: '/manager/products/channels', label: 'Каналы и расчёт цены' },
        { href: '/manager/products/packaging', label: 'Упаковка и новинки' },
      ]} />
      <div>{children}</div>
    </div>
  );
}
