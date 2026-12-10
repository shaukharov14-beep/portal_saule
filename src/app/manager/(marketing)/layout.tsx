import { NavTabs } from '@/components/NavLinks';

/** Блок «Маркетинг»: соглашения о скидках и маркетинговые затраты по контрагентам. */
export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="stack">
      <NavTabs nested items={[
        { href: '/manager/agreements', label: 'Соглашения о скидках' },
        { href: '/manager/marketing', label: 'Маркетинговые затраты' },
      ]} />
      <div>{children}</div>
    </div>
  );
}
