import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="auth-wrap">
      <div className="card auth-card">
        <h1>Страница не найдена</h1>
        <p className="muted">Возможно, ссылка устарела или у вас нет доступа к этому объекту.</p>
        <Link href="/" className="btn">На главную</Link>
      </div>
    </main>
  );
}
