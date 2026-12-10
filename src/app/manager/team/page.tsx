import { createUser } from '@/app/actions/manager';
import { UsersTable } from '@/components/UsersTable';
import { Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';

export default async function TeamPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const users = await db()`
    select p.user_id, p.full_name, p.email, p.phone, p.role, p.client_role, p.active,
           (select max(last_seen_at) from sessions s where s.user_id = p.user_id) as last_seen
    from profiles p where p.tenant_id = ${user.tenant_id} and p.role in ('admin','manager')
    order by p.active desc, p.role, p.full_name`;
  const isAdmin = user.role === 'admin';

  return (
    <div className="stack">
      <div className="page-head"><div><h1>Сотрудники фабрики</h1><p className="muted" style={{ margin: 0 }}>Менеджеры и администраторы портала.</p></div></div>
      <Flash ok={sp.ok} error={sp.err} />
      <section className="card flush">
        <UsersTable users={users as never} back="/manager/team" canEdit={isAdmin} selfId={user.user_id} />
        {isAdmin && (
          <form action={createUser} className="stack" style={{ gap: 10, padding: 20, borderTop: '1px solid var(--line)' }}>
            <strong>Добавить сотрудника</strong>
            <div className="form-grid">
              <label className="field">ФИО<input name="full_name" required /></label>
              <label className="field">Email (для входа)<input name="email" type="email" required /></label>
              <label className="field">Телефон<input name="phone" type="tel" /></label>
              <label className="field">Роль
                <select name="role" defaultValue="manager">
                  <option value="manager">Менеджер</option>
                  <option value="admin">Администратор</option>
                </select>
              </label>
            </div>
            <div><button className="btn primary">Добавить</button></div>
          </form>
        )}
      </section>
    </div>
  );
}
