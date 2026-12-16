import { NavTabs } from '@/components/NavLinks';

/** Блок «Отчёты»: продажи по ассортименту, здоровье клиентов и данные для них (отчёт 1С, история продаж, правила плана). */
export default function ReportsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="stack">
      <NavTabs items={[
        { href: '/manager/reports', label: 'Продажи по ассортименту' },
        { href: '/manager/reports/health', label: 'Здоровье клиентов' },
        { href: '/manager/reports/data', label: 'Данные и план' },
      ]} />
      <div>{children}</div>
    </div>
  );
}
