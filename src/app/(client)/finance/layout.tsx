import { NavTabs } from '@/components/NavLinks';

export default function FinanceLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="stack">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div><h1>Финансы</h1><p className="muted" style={{ margin: 0 }}>Взаиморасчёты, оплаты и бухгалтерские документы по данным 1С.</p></div>
      </div>
      <NavTabs items={[
        { href: '/finance', label: 'Взаиморасчёты' },
        { href: '/finance/documents', label: 'Документы' },
      ]} />
      {children}
    </div>
  );
}
