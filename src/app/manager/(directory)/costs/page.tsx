import { uploadCosts } from '@/app/actions/analytics';
import { Empty, Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { num } from '@/lib/fmt';
import { fmtDate, fmtDateTime, todayKz } from '@/lib/money';
import { TABLE_ACCEPT } from '@/lib/tabular';

export default async function CostsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const today = todayKz();
  const rows = await sql`
    select p.id, p.sku, p.name, p.unit, p.weight_net, p.group_name, c.cost, c.valid_from, c.uploaded_at,
           (select count(*) from product_costs x where x.product_id = p.id)::int as versions
    from products p
    left join lateral (
      select cost, valid_from, uploaded_at from product_costs pc
      where pc.tenant_id = p.tenant_id and pc.product_id = p.id and pc.valid_from <= ${today}
      order by valid_from desc limit 1) c on true
    where p.tenant_id = ${user.tenant_id} and p.active
    order by c.cost is null desc, p.group_name nulls last, p.name`;
  const missing = rows.filter((r) => r.cost === null).length;
  const noWeight = rows.filter((r) => r.weight_net === null && !['кг', 'kg'].includes(String(r.unit).toLowerCase())).length;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Плановая себестоимость</h1>
          <p className="muted" style={{ margin: 0 }}>Себестоимость единицы товара в тенге без НДС. По ней дашборд считает маржу и рентабельность продаж.</p>
        </div>
      </div>
      <Flash ok={sp.ok} error={sp.err} />

      <section className="card">
        <h2>Загрузить файл</h2>
        <form action={uploadCosts} className="form-grid">
          <label className="field">Файл Excel (.xlsx) или CSV
            <input type="file" name="file" accept={TABLE_ACCEPT} required />
          </label>
          <label className="field">Действует с
            <input type="date" name="valid_from" required defaultValue={today.slice(0, 8) + '01'} />
          </label>
          <div><button className="btn primary">Загрузить</button></div>
        </form>
        <div className="small muted" style={{ marginTop: 12 }}>
          <p style={{ margin: '0 0 6px' }}>В первой строке — заголовки. Нужны две колонки:</p>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            <li><strong>Артикул</strong> (или код 1С, штрихкод) — либо <strong>Наименование</strong> точно как в справочнике товаров;</li>
            <li><strong>Себестоимость</strong> — за единицу товара (штуку, коробку или кг — как единица в каталоге), ₸ без НДС.</li>
          </ul>
          <p style={{ margin: '6px 0 0' }}>Каждая загрузка сохраняется с датой «Действует с»: реализации считаются по себестоимости, действовавшей на их дату, старые расчёты не меняются. Повторная загрузка на ту же дату заменяет значения.</p>
        </div>
      </section>

      <section className="card flush">
        <h2>Товары и действующая себестоимость</h2>
        {(missing > 0 || noWeight > 0) && (
          <div style={{ padding: '0 18px 12px' }} className="stack">
            {missing > 0 && <div className="alert warn">Без себестоимости: {missing} из {rows.length} товаров. Их продажи не попадут в расчёт маржи — дашборд покажет, на какую долю выручки есть себестоимость.</div>}
            {noWeight > 0 && <div className="alert warn">Без веса нетто: {noWeight} товаров. Вес приходит из 1С в справочнике номенклатуры — без него продажи не пересчитываются в тонны.</div>}
          </div>
        )}
        {rows.length === 0 ? <Empty>Товаров пока нет: справочник приходит из 1С.</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Товар</th><th className="hide-sm">Ед.</th><th className="num hide-sm">Вес нетто, кг</th><th className="num">Себестоимость, ₸</th><th className="hide-sm">Действует с</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.name}<div className="small muted">{[r.sku, r.group_name].filter(Boolean).join(' · ')}</div></td>
                  <td className="hide-sm">{r.unit}</td>
                  <td className="num hide-sm">{r.weight_net !== null ? num(Number(r.weight_net), 3) : <span className="badge warn">нет</span>}</td>
                  <td className="num">{r.cost !== null ? num(Number(r.cost), 2) : <span className="badge warn">нет</span>}</td>
                  <td className="hide-sm small muted">{r.valid_from ? <>{fmtDate(r.valid_from)}{r.versions > 1 && ` · версий: ${r.versions}`}<div title="Загружено">{fmtDateTime(r.uploaded_at)}</div></> : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>
    </div>
  );
}
