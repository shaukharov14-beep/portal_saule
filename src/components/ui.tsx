import { DOC_KIND, ORDER_STATUS, ORDER_TONE, PAYMENT_STATUS, PAYMENT_TONE } from '@/lib/labels';

/** Логотип из брендбука (векторный, цветной). Не искажать и не перекрашивать. */
export function Logo({ height = 34 }: { height?: number }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src="/saule-logo.svg" alt="Saule — Konditerlik fabrikasy" height={height} width={Math.round(height * 340 / 166)} className="brand-logo" />;
}

export function Brand({ subtitle }: { subtitle: string }) {
  return (
    <span className="brand">
      <Logo />
      <small>{subtitle}</small>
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
