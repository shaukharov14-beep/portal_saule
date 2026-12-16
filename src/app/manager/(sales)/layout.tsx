import { NavTabs } from '@/components/NavLinks';

/**
 * Блок «Продажи»: CRM (путь от кандидата до клиента, план и KPI), OMS (заказы), Маркетинг (соглашения и затраты), Лидерборд.
 * Адреса прежние: CRM — /manager/sales, OMS — /manager/orders, Маркетинг — /manager/agreements и /manager/marketing.
 */
export default function SalesLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="stack">
      <NavTabs items={[
        { href: '/manager/sales', label: 'CRM', match: ['/manager/sales/client', '/manager/sales/new', '/manager/sales/plans', '/manager/sales/scoring'] },
        { href: '/manager/orders', label: 'OMS', match: ['/manager/orders'] },
        { href: '/manager/agreements', label: 'Маркетинг', match: ['/manager/agreements', '/manager/marketing'] },
        { href: '/manager/sales/leaderboard', label: 'Лидерборд' },
      ]} />
      <div>{children}</div>
    </div>
  );
}
