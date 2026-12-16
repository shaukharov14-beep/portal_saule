import { NavTabs } from '@/components/NavLinks';

/** Блок «Маркетинг»: соглашения о скидках и маркетинговые затраты по контрагентам и бюджет как % оборота. */
export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="stack">
      <NavTabs nested items={[
        { href: '/manager/agreements', label: 'Соглашения' },
        { href: '/manager/marketing', label: 'Маркетинговые затраты', exact: true },
        { href: '/manager/marketing/budget', label: 'Бюджет от оборота' },
      ]} />
      <div>{children}</div>
    </div>
  );
}
