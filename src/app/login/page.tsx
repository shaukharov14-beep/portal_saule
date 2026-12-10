import { redirect } from 'next/navigation';
import { Brand } from '@/components/ui';
import { currentUser } from '@/lib/auth';
import { LoginForm } from './LoginForm';

export const metadata = { title: 'Вход — портал КФ «Сауле»' };

export default async function LoginPage() {
  const user = await currentUser().catch(() => null);
  if (user) redirect(user.role === 'client' ? '/' : '/manager');
  return (
    <main className="auth-wrap">
      <div className="card auth-card">
        <Brand subtitle="Портал контрагентов" />
        <h1 style={{ marginBottom: 16 }}>Вход</h1>
        <LoginForm />
      </div>
    </main>
  );
}
