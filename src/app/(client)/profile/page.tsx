import { saveCompany } from '@/app/actions/profile';
import { Flash } from '@/components/ui';
import { requireClient } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtDateTime } from '@/lib/money';
import { COMPANY_SECTIONS } from '@/lib/portal/profile';

export default async function CompanyProfilePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireClient();
  const sql = db();
  const [cp] = await sql`select name, bin from counterparties where id = ${user.counterparty_id}`;
  const [p] = await sql`
    select cpp.*, u.full_name as updated_by_name from counterparty_profiles cpp
    left join profiles u on u.user_id = cpp.updated_by
    where cpp.counterparty_id = ${user.counterparty_id}`;
  // Пока анкета пустая — подставляем наименование и БИН из 1С.
  const value = (k: string) => (p ? p[k] : k === 'legal_name' ? cp.name : k === 'bin' ? cp.bin : null) ?? '';

  return (
    <form action={saveCompany} className="stack">
      <Flash ok={sp.ok} error={sp.err} />
      {COMPANY_SECTIONS.map((s) => (
        <section key={s.title} className="card stack" style={{ gap: 12 }}>
          <h2 style={{ margin: 0 }}>{s.title}</h2>
          <div className="form-grid">
            {s.fields.map((f) => (
              <label key={f.key} className="field" style={f.wide ? { gridColumn: '1 / -1' } : undefined}>
                {f.label}
                <input name={f.key} defaultValue={value(f.key)} placeholder={f.hint} maxLength={500}
                  type={f.key === 'company_email' ? 'email' : f.key === 'company_phone' ? 'tel' : 'text'} />
              </label>
            ))}
          </div>
        </section>
      ))}
      <div className="row">
        <button className="btn primary">Сохранить анкету</button>
        {p && <span className="small muted">Изменено {fmtDateTime(p.updated_at)}{p.updated_by_name && ` · ${p.updated_by_name}`}</span>}
      </div>
    </form>
  );
}
