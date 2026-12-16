import Link from 'next/link';
import { mslSave } from '@/app/actions/modules';
import { Empty, Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { pct, tons } from '@/lib/fmt';
import { ALL_SCOPE, missingMigration, mslProducts, mslScopes, type MslProduct } from '@/lib/portal/msl';

/**
 * Обязательный ассортимент (MSL): SKU, которые должны быть у каждого дистрибьютора.
 * Общий список и, при необходимости, отдельные списки для групп покупателей 1С.
 */
export default async function MslPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const scopes = await mslScopes(sql, user.tenant_id);
  const scope = sp.scope && scopes.includes(sp.scope) ? sp.scope : ALL_SCOPE;
  let products: MslProduct[] = [];
  let needMigration = false;
  try {
    products = await mslProducts(sql, user.tenant_id, scope);
  } catch (e) {
    if (!missingMigration(e)) throw e;
    needMigration = true;
  }
  const inList = products.filter((p) => p.in_list);
  const back = `/manager/products/msl${scope === ALL_SCOPE ? '' : `?scope=${encodeURIComponent(scope)}`}`;
  const clients = products[0]?.clients ?? 0;
  const listShare = inList.reduce((s, p) => s + p.share, 0);

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Обязательный ассортимент</h1>
          <p className="muted" style={{ margin: 0 }}>
            SKU, которые должны быть у каждого дистрибьютора. У клиента действует список его группы покупателей 1С, а если он не задан — общий.
            Выполнение — доля SKU списка, которые клиент закупал за последние 90 дней. Его видят менеджер (индекс здоровья, цели квартала) и сам клиент («Наш план»).
          </p>
        </div>
        {scopes.length > 0 && (
          <form className="row" method="get">
            <label className="field" style={{ gridAutoFlow: 'column', alignItems: 'center', gap: 8 }}>
              <span>Список</span>
              <select name="scope" defaultValue={scope}>
                <option value={ALL_SCOPE}>Общий (для всех)</option>
                {scopes.map((s) => <option key={s} value={s}>Группа: {s}</option>)}
              </select>
            </label>
            <button className="btn">Открыть</button>
          </form>
        )}
      </div>
      <Flash ok={sp.ok} error={sp.err} />
      {needMigration ? (
        <section className="card"><p style={{ margin: 0 }}>Чтобы вести список, выполните миграцию <b>db/migrations/0018_prototype_modules.sql</b> в Supabase SQL Editor.</p></section>
      ) : (
        <>
          <div className="tiles">
            <div className="tile"><div className="label">В списке</div><div className="value">{inList.length}</div><div className="hint">SKU {scope === ALL_SCOPE ? 'общего списка' : `группы «${scope}»`}</div></div>
            <div className="tile"><div className="label">Доля в объёме</div><div className="value">{pct(listShare)}</div><div className="hint">этих SKU в продажах группы за 90 дней</div></div>
            <div className="tile"><div className="label">Клиентов</div><div className="value">{clients}</div><div className="hint">действующих в группе</div></div>
          </div>
          <form action={mslSave} className="card flush">
            <input type="hidden" name="scope" value={scope} />
            <input type="hidden" name="back" value={back} />
            <h2>Выбор SKU</h2>
            <p className="small muted" style={{ padding: '0 20px', margin: '-6px 0 8px' }}>
              Подсказка для выбора: сколько клиентов группы закупали товар за 90 дней (проникновение) и его доля в килограммах. Обычно в список берут 10–20 SKU-локомотивов и 2–3 новинки.
            </p>
            {products.length ? (
              <div className="table-wrap">
                <table className="data">
                  <thead><tr><th style={{ width: 40 }}></th><th>Товар</th><th className="num">Проникновение</th><th className="num">90 дней</th><th className="num">Доля</th></tr></thead>
                  <tbody>
                    {products.map((p) => (
                      <tr key={p.id}>
                        <td><input type="checkbox" name="pid" value={p.id} defaultChecked={p.in_list} aria-label={p.name} /></td>
                        <td>{p.name} {p.novelty && <span className="badge info">новинка</span>}<div className="small muted">{p.group_name ?? ''}</div></td>
                        <td className="num">{p.clients ? `${p.buyers} из ${p.clients}` : p.buyers}</td>
                        <td className="num">{tons(p.kg90, 2)}</td>
                        <td className="num">{pct(p.share, 1)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <Empty>Нет товаров с продажами или в прайс-листе.</Empty>}
            <div className="row" style={{ padding: 16 }}>
              <button className="btn primary">Сохранить список</button>
              <Link href="/manager/reports/health" className="small">Выполнение по клиентам — в «Здоровье клиентов»</Link>
            </div>
          </form>
        </>
      )}
    </div>
  );
}
