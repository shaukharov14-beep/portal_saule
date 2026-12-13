import { saveBusiness } from '@/app/actions/profile';
import { Flash } from '@/components/ui';
import { requireClient } from '@/lib/auth';
import { db } from '@/lib/db';
import { BUSINESS_SECTIONS } from '@/lib/portal/profile';

/** Анкета бизнеса: штат, доставка, клиентская база по каналам, портфель, склад. Видит менеджер фабрики. */
export default async function BusinessProfilePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireClient();
  const [p] = await db()`select business from counterparty_profiles where counterparty_id = ${user.counterparty_id}`;
  const b = (p?.business ?? {}) as Record<string, unknown>;
  const val = (k: string) => (b[k] === undefined || b[k] === null ? '' : String(b[k]));

  return (
    <form action={saveBusiness} className="stack">
      <Flash ok={sp.ok} error={sp.err} />
      <p className="muted small" style={{ margin: 0 }}>Эти данные помогают фабрике планировать ассортимент, маркетинг и поддержку вашей команды. Видит только ваш менеджер КФ «Сауле».</p>
      {BUSINESS_SECTIONS.map((s) => (
        <section key={s.title} className="card stack" style={{ gap: 12 }}>
          <h2 style={{ margin: 0 }}>{s.title}</h2>
          {s.note && <p className="small muted" style={{ margin: 0 }}>{s.note}</p>}
          <div className="form-grid">
            {s.fields.map((f) => (
              <label key={f.key} className="field" style={f.wide ? { gridColumn: '1 / -1' } : undefined}>
                {f.label}
                {f.type === 'area' ? <textarea name={f.key} defaultValue={val(f.key)} placeholder={f.hint} maxLength={2000} />
                  : f.type === 'choice' ? (
                    <select name={f.key} defaultValue={val(f.key)}>
                      {f.options!.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                  ) : <input name={f.key} defaultValue={val(f.key)} placeholder={f.hint} inputMode={f.type === 'int' ? 'numeric' : undefined} maxLength={300} />}
              </label>
            ))}
          </div>
        </section>
      ))}
      <div><button className="btn primary">Сохранить</button></div>
    </form>
  );
}
