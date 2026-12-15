import Link from 'next/link';
import { contractSettings } from '@/app/actions/contracts';
import { Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { getFactory, getTemplate, imageDataUri, PLACEHOLDERS } from '@/lib/portal/contracts';
import { CONTRACT_KINDS } from '@/lib/portal/terms';
import { FACTORY_DOC_DEFAULTS, FACTORY_DOC_FIELDS, getFactoryDocs } from '@/lib/portal/shipdocs';

export default async function ContractSettingsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const kind = (['distributor', 'supply', 'stm'] as const).find((k) => k === sp.kind) ?? 'distributor';
  const t = await getTemplate(sql, user.tenant_id, kind);
  const f = await getFactory(sql, user.tenant_id);
  const docs = await getFactoryDocs(sql, user.tenant_id);
  const [sign, stamp] = await Promise.all([imageDataUri(sql, user.tenant_id, f?.sign_file_id), imageDataUri(sql, user.tenant_id, f?.stamp_file_id)]);
  return (
    <div className="stack">
      <div><Link href="/manager/contracts" className="small">← Договоры</Link></div>
      <h1>Шаблон договора и реквизиты фабрики</h1>
      <Flash ok={sp.ok} error={sp.err} />
      <section className="card">
        <h2>Реквизиты, подпись и печать фабрики</h2>
        <form action={contractSettings} className="stack" style={{ gap: 10 }}>
          <input type="hidden" name="section" value="factory" />
          <div className="grid-2">
            <label className="field">Наименование<input name="legal_name" defaultValue={f?.legal_name ?? ''} placeholder="ТОО «Кондитерская фабрика «Сауле»" /></label>
            <label className="field">Город заключения<input name="city_name" defaultValue={f?.city_name ?? ''} placeholder="Тараз" /></label>
            <label className="field">ФИО руководителя<input name="director_name" defaultValue={f?.director_name ?? ''} /></label>
            <label className="field">Должность<input name="director_position" defaultValue={f?.director_position ?? ''} placeholder="Директор" /></label>
            <label className="field">Действует на основании<input name="director_basis" defaultValue={f?.director_basis ?? ''} placeholder="Устава" /></label>
          </div>
          <label className="field">Реквизиты блоком (БИН, адрес, банк, ИИК, БИК, КБе)<textarea name="requisites" rows={5} defaultValue={f?.requisites ?? ''} /></label>
          <div className="grid-2">
            {([['sign', 'Подпись руководителя', sign], ['stamp', 'Печать', stamp]] as const).map(([key, label, src]) => (
              <div key={key} className="stack" style={{ gap: 6 }}>
                <strong className="small">{label}</strong>
                <div className="seal-preview">{src ? <img src={src} alt={label} /> : <span className="muted small">не загружена</span>}</div>
                <input type="file" name={key} accept=".png,.jpg,.jpeg" />
                {src && <label className="small row" style={{ gap: 6 }}><input type="checkbox" name={`remove_${key}`} value="1" /> удалить</label>}
              </div>
            ))}
          </div>
          <div><button className="btn primary">Сохранить реквизиты</button></div>
        </form>
      </section>
      <section className="card" id="docs">
        <h2>Реквизиты для отгрузочных документов</h2>
        <p className="small muted">Инвойс, упаковочный лист, спецификация, CMR и ТТН. Пустое поле — значение из шаблона (показано серым). Банковские реквизиты берутся по валюте договора.</p>
        <form action={contractSettings} className="stack" style={{ gap: 10 }}>
          <input type="hidden" name="section" value="docs" />
          <div className="grid-2">
            {FACTORY_DOC_FIELDS.map((fl) => fl.rows ? (
              <label key={fl.key} className="field">{fl.label}<textarea name={fl.key} rows={fl.rows} defaultValue={docs.saved[fl.key] ?? ''} placeholder={FACTORY_DOC_DEFAULTS[fl.key]} /></label>
            ) : (
              <label key={fl.key} className="field">{fl.label}<input name={fl.key} defaultValue={docs.saved[fl.key] ?? ''} placeholder={FACTORY_DOC_DEFAULTS[fl.key]} /></label>
            ))}
          </div>
          <div><button className="btn primary">Сохранить реквизиты для документов</button></div>
        </form>
      </section>
      <section className="card">
        <h2>Текст договора</h2>
        <nav className="seg" aria-label="Тип договора" style={{ marginBottom: 10 }}>
          {(['distributor', 'supply', 'stm'] as const).map((k) => (
            <Link key={k} href={`/manager/contracts/settings?kind=${k}`} aria-current={k === kind ? 'page' : undefined}>{CONTRACT_KINDS[k].replace(/ \(наш образец\)/, '')}</Link>
          ))}
        </nav>
        <p className="small muted">Вставьте текст юриста — свой для каждого типа договора. Поля в двойных фигурных скобках подставляются при составлении договора. Изменение шаблона не меняет уже составленные договоры.
          {'own' in t && ' Своего текста для этого типа ещё нет — показан образец договора поставки; сохраните текст юриста.'}
          {' '}Договор по шаблону контрагента (сети) текста на портале не имеет — только условия.</p>
        <form action={contractSettings} className="stack" style={{ gap: 10 }}>
          <input type="hidden" name="section" value="template" />
          <input type="hidden" name="kind" value={kind} />
          <label className="field">Название<input name="title" defaultValue={t.title} /></label>
          <textarea name="body" rows={28} defaultValue={t.body} style={{ fontFamily: 'ui-monospace, monospace', fontSize: 13 }} />
          <div><button className="btn primary">Сохранить шаблон</button></div>
        </form>
        <details style={{ marginTop: 12 }}>
          <summary className="small">Поля для подстановки</summary>
          <table className="data" style={{ marginTop: 8 }}><tbody>
            {PLACEHOLDERS.map((p) => <tr key={p.key}><td className="nowrap"><code>{`{{${p.key}}}`}</code></td><td className="small">{p.label}</td></tr>)}
          </tbody></table>
        </details>
      </section>
    </div>
  );
}
