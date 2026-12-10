import { saveMyContact } from '@/app/actions/profile';
import { Flash } from '@/components/ui';
import { requireClient } from '@/lib/auth';
import { db } from '@/lib/db';
import { CLIENT_ROLE } from '@/lib/labels';

export default async function MyContactPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireClient();
  const [me] = await db()`select full_name, position, phone, email, client_role from profiles where user_id = ${user.user_id}`;

  return (
    <form action={saveMyContact} className="stack">
      <Flash ok={sp.ok} error={sp.err} />
      <section className="card stack" style={{ gap: 12 }}>
        <h2 style={{ margin: 0 }}>Контактное лицо в портале</h2>
        <p className="muted small" style={{ margin: 0 }}>По этим данным менеджер КФ «Сауле» связывается с вами по заказам.</p>
        <div className="form-grid">
          <label className="field">ФИО<input name="full_name" defaultValue={me.full_name} required maxLength={200} /></label>
          <label className="field">Должность<input name="position" defaultValue={me.position ?? ''} placeholder="Менеджер по закупкам" maxLength={200} /></label>
          <label className="field">Телефон<input name="phone" type="tel" defaultValue={me.phone ?? ''} placeholder="+7 7xx xxx xx xx" maxLength={50} /></label>
          <label className="field">Email (вход в портал)<input value={me.email ?? ''} disabled /></label>
        </div>
        <p className="small muted" style={{ margin: 0 }}>
          Роль: {CLIENT_ROLE[me.client_role] ?? '—'}. Email используется для входа — чтобы сменить его, обратитесь к менеджеру.
        </p>
      </section>
      <div><button className="btn primary">Сохранить</button></div>
    </form>
  );
}
