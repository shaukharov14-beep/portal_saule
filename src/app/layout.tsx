import './globals.css';

export const metadata = { title: 'Портал контрагентов — КФ «Сауле»', description: 'Заказы, документы и баланс' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ru">
      <body>{children}</body>
    </html>
  );
}
