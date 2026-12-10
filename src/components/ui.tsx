import { DOC_KIND, ORDER_STATUS, ORDER_TONE, PAYMENT_STATUS, PAYMENT_TONE } from '@/lib/labels';

export function Logo({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="16" cy="16" r="7" fill="#d9831f" />
      {Array.from({ length: 8 }, (_, i) => (
        <rect key={i} x="15" y="1.5" width="2" height="5" rx="1" fill="#e9a13f"
          transform={`rotate(${i * 45} 16 16)`} />
      ))}
    </svg>
  );
}

export function Brand({ subtitle }: { subtitle: string }) {
  return (
    <span className="brand">
      <Logo />
      <span>Сауле<small>{subtitle}</small></span>
    </span>
  );
}

export function OrderBadge({ status }: { status: string }) {
  return <span className={`badge ${ORDER_TONE[status] ?? ''}`}>{ORDER_STATUS[status] ?? status}</span>;
}

export function PaymentBadge({ status }: { status: string }) {
  return <span className={`badge ${PAYMENT_TONE[status] ?? ''}`}>{PAYMENT_STATUS[status] ?? status}</span>;
}

export function docLabel(kind: string) {
  return DOC_KIND[kind] ?? kind;
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function Flash({ ok, error }: { ok?: string; error?: string }) {
  if (error) return <div className="alert bad">{error}</div>;
  if (ok) return <div className="alert ok">{ok}</div>;
  return null;
}
