import { NavTabs } from '@/components/NavLinks';

/** CRM — система управления отношениями с клиентом: воронка от кандидата до клиента, цели квартала, план и KPI дистрибьюторов, шкала оценки. */
export default function CrmLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="stack">
      <NavTabs items={[
        { href: '/manager/sales', label: 'Воронка', match: ['/manager/sales/client', '/manager/sales/new'] },
        { href: '/manager/sales/goals', label: 'Цели квартала' },
        { href: '/manager/sales/plans', label: 'План и KPI' },
        { href: '/manager/sales/scoring', label: 'Шкала оценки' },
      ]} />
      <div>{children}</div>
    </div>
  );
}
