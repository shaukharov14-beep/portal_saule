import { managerShipDocs } from '@/app/actions/manager';
import { fmtDateTime } from '@/lib/money';
import { DOC_KINDS, ORDER_DOC_FIELDS, type ShipDocs } from '@/lib/portal/shipdocs';

/** Заказ → отгрузочные документы: выбор по одному или комплектом, плюс данные рейса. */
export function ShipDocsCard({ s }: { s: ShipDocs }) {
  const href = `/shipdocs/${encodeURIComponent(s.order.number)}`;
  const warn = [
    s.missing.gross > 0 && `вес у ${s.missing.gross} поз.`,
    s.missing.places > 0 && `вложение в коробку у ${s.missing.places} поз.`,
    s.missing.volume > 0 && `объём коробки у ${s.missing.volume} поз.`,
  ].filter(Boolean);
  const transportEmpty = !s.d.vehicle_plate && !s.d.driver;
  return (
    <section className="card stack" style={{ gap: 12 }}>
      <h2 style={{ margin: 0 }}>Отгрузочные документы</h2>
      <form action={href} method="get" target="_blank" className="stack" style={{ gap: 8 }}>
        <div className="row" style={{ flexWrap: 'wrap', gap: 14 }}>
          {DOC_KINDS.map((k, i) => (
            <label key={k.key} className="row" style={{ gap: 6 }}>
              <input type="checkbox" name="d" value={k.key} defaultChecked /> {i + 1}. {k.label}
            </label>
          ))}
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button className="btn primary">Сформировать выбранные</button>
          <a className="btn" href={`${href}?d=all`} target="_blank" rel="noopener">Весь комплект</a>
          {DOC_KINDS.map((k) => (
            <a key={k.key} className="btn small" href={`${href}?d=${k.key}`} target="_blank" rel="noopener">{k.label.replace(/ \(.*\)/, '')}</a>
          ))}
        </div>
        <p className="small muted" style={{ margin: 0 }}>Документы открываются в новой вкладке: «Печать / PDF» сохраняет их одним файлом, каждый документ — с новой страницы.</p>
      </form>
      {warn.length > 0 && (
        <div className="alert warn small">Не заполнено в «Товары → Упаковка»: {warn.join(', ')} — в упаковочном листе и CMR будет «—», итог можно указать вручную ниже.</div>
      )}
      <details open={transportEmpty}>
        <summary><strong>Данные для документов</strong> <span className="small muted">— машина, водитель, номера, условия{s.savedAt && ` · сохранено ${fmtDateTime(s.savedAt as Date)}`}</span></summary>
        <form action={managerShipDocs} className="stack" style={{ gap: 12, marginTop: 12 }}>
          <input type="hidden" name="number" value={s.order.number} />
          {ORDER_DOC_FIELDS.map((g) => (
            <fieldset key={g.group} className="stack" style={{ gap: 8, border: 0, padding: 0, margin: 0 }}>
              <strong className="small">{g.group}</strong>
              <div className="grid-2">
                {g.fields.map((f) => 'rows' in f ? (
                  <label key={f.key} className="field">{f.label}<textarea name={f.key} rows={f.rows} defaultValue={s.d[f.key]} /></label>
                ) : (
                  <label key={f.key} className="field">{f.label}
                    <input name={f.key} type={'type' in f ? f.type : 'text'} defaultValue={s.d[f.key]}
                      placeholder={'placeholder' in f ? f.placeholder : f.key === 'places' ? String(s.totals.places || '') : f.key === 'gross_kg' ? s.totals.gross.toFixed(1) : f.key === 'volume_m3' ? s.totals.volume.toFixed(2) : undefined} />
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
          <div><button className="btn">Сохранить данные</button></div>
          <p className="small muted" style={{ margin: 0 }}>Реквизиты фабрики, банк и подписант — «Справочники → Договоры → Шаблон и реквизиты».</p>
        </form>
      </details>
    </section>
  );
}
