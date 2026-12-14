import { NavTabs } from '@/components/NavLinks';

/** Блок «Продажи»: CRM по контрагентам, лидерборд территорий, подбор новых дистрибьюторов, заказы. Адрес заказов прежний (/manager/orders). */
export default function SalesLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="stack">
      <NavTabs items={[
        { href: '/manager/sales', label: 'Воронка', match: ['/manager/sales/client', '/manager/sales/new'] },
        { href: '/manager/sales/leaderboard', label: 'Лидерборд' },
        { href: '/manager/sales/candidates', label: 'Рейтинг кандидатов', match: ['/manager/sales/candidates'] },
        { href: '/manager/orders', label: 'Заказы', match: ['/manager/orders'] },
      ]} />
      <div>{children}</div>
    </div>
  );
}
