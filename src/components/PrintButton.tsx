'use client';

export function PrintButton({ children = 'Печать / сохранить в PDF' }: { children?: React.ReactNode }) {
  return <button type="button" className="btn primary" onClick={() => window.print()}>{children}</button>;
}
