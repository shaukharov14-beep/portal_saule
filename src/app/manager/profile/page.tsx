import { saveManagerProfile } from '@/app/actions/manager';
import { Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { ROLE } from '@/lib/labels';
import { fmtDateTime } from '@/lib/money';

export default async function ManagerProfilePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const [me] = await sql`
    select full_name, position, phone, email, role, created_at from profiles where user_id = ${user.user_id}`;
  const [sess] = await sql`
    select count(*)::int as n, max(last_seen_at) as last from sessions
    where user_id = ${user.user_id} and revoked_at is null and expires_at > now()`;

  return (
    <div className="stack">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div><h1>Личный кабинет</h1><p className="muted" style={{ margin: 0 }}>Ваши анкетные данные в портале.</p></div>
      </div>
      <Flash ok={sp.ok} error={sp.err} />
      <form action={saveManagerProfile} className="stack">
        <section className="card stack" style={{ gap: 12 }}>
          <h2 style={{ margin: 0 }}>Анкета</h2>
          <div className="form-grid">
            <label className="field">ФИО<input name="full_name" defaultValue={me.full_name} required maxLength={200} /></label>
            <label className="field">Должность<input name="position" defaultValue={me.position ?? ''} placeholder="Менеджер по продажам" maxLength={200} /></label>
            <label className="field">Телефон<input name="phone" type="tel" defaultValue={me.phone ?? ''} placeholder="+7 7xx xxx xx xx" maxLength={50} /></label>
            <label className="field">Email (вход в портал)<input value={me.email ?? ''} disabled /></label>
          </div>
          <p className="small muted" style={{ margin: 0 }}>
            Роль: {ROLE[me.role]}. Email используется для входа — чтобы сменить его, обратитесь к администратору портала.
          </p>
        </section>
        <div><button className="btn primary">Сохранить</button></div>
      </form>
      <section className="card">
        <h2 style={{ marginTop: 0 }}>Вход</h2>
        <p className="small muted" style={{ margin: 0 }}>
          В портале с {fmtDateTime(me.created_at)}. Активных сеансов: {sess.n}{sess.last ? `, последняя активность ${fmtDateTime(sess.last)}` : ''}.
        </p>
      </section>
    </div>
  );
}
