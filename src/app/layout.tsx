export const metadata = { title: 'Портал контрагентов', description: 'КФ «Сауле»' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ru">
      <body>{children}</body>
    </html>
  );
}
