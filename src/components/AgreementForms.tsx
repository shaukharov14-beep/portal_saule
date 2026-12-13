import Link from 'next/link';
import { UPLOAD_ACCEPT } from '@/lib/files';
import { fmtDate, fmtMoney, plusDays, todayKz } from '@/lib/money';
import { COMMIT_UNIT, KINDS } from '@/lib/portal/marketing';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Выбор вида соглашения: карточки со ссылками ?kind=. */
export function KindPicker({ base, extra = '' }: { base: string; extra?: string }) {
  return (
    <div className="kind-grid">
      {Object.entries(KINDS).map(([k, m]) => (
        <Link key={k} href={`${base}?kind=${k}${extra}`} className="card kind-card">
          <strong>{m.label}</strong>
          <span className="small muted">{m.hint}</span>
          <span className="small">{m.budget ? 'Бюджет, согласование, отчёт об исполнении' : 'Цена в каталоге после согласования'}</span>
        </Link>
      ))}
    </div>
  );
}

/** Поля чисел и периода: одинаковы для нового соглашения и встречного предложения. */
export function TermsFields({ kind, a }: { kind: string; a?: Row }) {
  const m = KINDS[kind];
  const d = (v: unknown) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : '');
  return (
    <div className="form-grid">
      <label className="field">Действует с<input type="date" name="valid_from" required defaultValue={d(a?.valid_from) || todayKz()} /></label>
      <label className="field">по<input type="date" name="valid_to" required defaultValue={d(a?.valid_to) || plusDays(todayKz(), 90)} /></label>
      {m.pct && <label className="field">Скидка, %<input name="value_pct" inputMode="decimal" required defaultValue={a?.value_pct ?? ''} placeholder="например 5" /></label>}
      {m.budget && <label className="field">Бюджет, ₸<input name="budget_kzt" inputMode="decimal" required defaultValue={a?.budget_kzt ?? ''} placeholder="например 500 000" /></label>}
      {m.sampling && <>
        <label className="field">Единиц на одну точку<input name="units_per_outlet" type="number" min={1} required defaultValue={a?.units_per_outlet ?? ''} /></label>
        <label className="field">Количество точек<input name="outlets" type="number" min={1} required defaultValue={a?.outlets ?? ''} /></label>
      </>}
      {m.commitment && <>
        <label className="field">Обязательство клиента: закупить<input name="commit_qty" inputMode="decimal" defaultValue={a?.commit_qty ?? ''} placeholder="объём за период" /></label>
        <label className="field">в
          <select name="commit_unit" defaultValue={a?.commit_unit ?? 'kg'}>
            {Object.entries(COMMIT_UNIT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
      </>}
    </div>
  );
}

/** Таблица цен по товарам: спеццена (цена закупки) или акционная цена (цена клиента для точек). */
export function PriceTable({ kind, products, currency, values }: {
  kind: string; products: Row[]; currency: string; values?: Map<string, string>;
}) {
  const promo = kind === 'promo_price';
  return (
    <div className="table-wrap" style={{ maxHeight: 420, overflow: 'auto' }}>
      <table className="data">
        <thead><tr><th>Товар</th><th className="num">Цена договора</th><th className="num">{promo ? 'Акционная цена для точек' : `Спеццена, ${currency}`}</th></tr></thead>
        <tbody>
          {products.map((p) => (
            <tr key={p.id}>
              <td>{p.name}<div className="small muted">{[p.sku && `арт. ${p.sku}`, p.group_name].filter(Boolean).join(' · ')}</div></td>
              <td className="num">{p.base_price ? fmtMoney(String(p.base_price)) : '—'}</td>
              <td className="num"><input className="qty" name={`price_${p.id}`} inputMode="decimal" defaultValue={values?.get(p.id) ?? ''} placeholder="—" aria-label={`Цена: ${p.name}`} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Форма нового соглашения. hidden — counterparty_id для менеджера. */
export function AgreementForm({ kind, action, data, hidden, cancelHref }: {
  kind: string;
  action: (form: FormData) => Promise<void>;
  data: { contracts: Row[]; groups: Row[]; products: Row[]; currency: string };
  hidden?: Record<string, string>;
  cancelHref: string;
}) {
  const m = KINDS[kind];
  return (
    <form action={action} className="stack">
      <input type="hidden" name="kind" value={kind} />
      {hidden && Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <section className="card stack" style={{ gap: 12 }}>
        <h2 style={{ margin: 0 }}>{m.label}</h2>
        <p className="small muted" style={{ margin: 0 }}>{m.hint}</p>
        <label className="field">Название<input name="title" maxLength={200} placeholder={m.label} /></label>
        <label className="field">Описание и условия
          <textarea name="description" maxLength={2000} placeholder={m.budget
            ? 'Что будет сделано, где, в какие сроки, как отчитаемся (фото, акты, чеки)'
            : 'За что скидка: объём, ассортимент, выкладка…'} />
        </label>
        <TermsFields kind={kind} />
        {data.contracts.length > 0 && (m.pct || m.prices) && (
          <fieldset className="row" style={{ border: 0, padding: 0, margin: 0, gap: 16 }}>
            <legend className="small muted" style={{ marginBottom: 6 }}>Договоры</legend>
            {data.contracts.map((c) => (
              <label key={c.id} className="row small" style={{ gap: 6 }}><input type="checkbox" name="contract" value={c.id} defaultChecked /> {c.number} · {c.currency}</label>
            ))}
          </fieldset>
        )}
      </section>

      {m.pct && (
        <section className="card stack" style={{ gap: 12 }}>
          <h2 style={{ margin: 0 }}>На что действует скидка</h2>
          <div className="row" style={{ gap: 16 }}>
            <label className="row small" style={{ gap: 6 }}><input type="radio" name="scope" value="all" defaultChecked /> Весь ассортимент</label>
            <label className="row small" style={{ gap: 6 }}><input type="radio" name="scope" value="group" /> Группы товаров</label>
            <label className="row small" style={{ gap: 6 }}><input type="radio" name="scope" value="sku" /> Отдельные товары</label>
          </div>
          <details><summary className="small">Группы ({data.groups.length})</summary>
            <div className="check-list">{data.groups.map((g) => <label key={g.guid} className="row small" style={{ gap: 6 }}><input type="checkbox" name="group" value={g.guid} /> {g.name ?? g.guid} <span className="muted">({g.n})</span></label>)}</div>
          </details>
          <details><summary className="small">Товары ({data.products.length})</summary>
            <div className="check-list">{data.products.map((p) => <label key={p.id} className="row small" style={{ gap: 6 }}><input type="checkbox" name="product" value={p.id} /> {p.name}</label>)}</div>
          </details>
        </section>
      )}
      {m.prices && (
        <section className="card flush">
          <h2>{kind === 'promo_price' ? 'Акционные цены в накладной' : 'Спеццены'}</h2>
          <p className="small muted" style={{ margin: '0 20px 12px' }}>Заполните цену только по нужным товарам.{kind === 'promo_price' && ' Фабрика компенсирует клиенту разницу с его обычной ценой в пределах бюджета.'}</p>
          <PriceTable kind={kind} products={data.products} currency={data.currency} />
        </section>
      )}
      {m.products && !m.pct && !m.prices && (
        <section className="card stack" style={{ gap: 8 }}>
          <h2 style={{ margin: 0 }}>Товары {kind === 'sampling' ? 'для семплинга' : 'в программе'}</h2>
          <p className="small muted" style={{ margin: 0 }}>Не отмечено — весь ассортимент.</p>
          <div className="check-list">{data.products.map((p) => <label key={p.id} className="row small" style={{ gap: 6 }}><input type="checkbox" name="product" value={p.id} /> {p.name}</label>)}</div>
        </section>
      )}
      <div className="row">
        <button className="btn primary">Отправить на согласование</button>
        <Link href={cancelHref} className="btn">Отмена</Link>
        <span className="small muted">Вы соглашаетесь с условиями при отправке; соглашение начнёт действовать, когда его примет вторая сторона.</span>
      </div>
    </form>
  );
}

/** Отчёт об исполнении (клиент). */
export function ReportForm({ action, number, free }: { action: (f: FormData) => Promise<void>; number: string; free: number }) {
  return (
    <form action={action} className="stack" style={{ gap: 10, padding: 20, borderTop: '1px solid var(--line)' }}>
      <strong>Отчитаться и запросить компенсацию</strong>
      <input type="hidden" name="number" value={number} />
      <div className="form-grid">
        <label className="field">Сумма к компенсации, ₸ (свободно {fmtMoney(free.toFixed(2), 'KZT')})<input name="amount_kzt" inputMode="decimal" required /></label>
        <label className="field">Комментарий<input name="comment" maxLength={2000} placeholder="что сделано, где, когда" /></label>
      </div>
      <label className="field">Подтверждение: фото, акты, чеки — до 5 файлов, вместе до 4 МБ
        <input name="files" type="file" multiple accept={UPLOAD_ACCEPT} required />
      </label>
      <div><button className="btn primary">Отправить отчёт</button></div>
    </form>
  );
}

export const periodLabel = (a: Row) => `${fmtDate(a.valid_from)} — ${fmtDate(a.valid_to)}`;
