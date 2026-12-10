'use client';

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="auth-wrap">
      <div className="card auth-card">
        <h1>Что-то пошло не так</h1>
        <p className="muted">Портал не смог открыть страницу. Обычно это временно — попробуйте ещё раз через минуту.</p>
        <button className="btn primary" onClick={reset}>Повторить</button>
      </div>
    </main>
  );
}
