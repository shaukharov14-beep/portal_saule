import Link from 'next/link';
import { toggleChannel } from '@/app/actions/pricing';
import { ChannelEditor } from '@/components/ChannelEditor';
import { Empty, Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { channelPrice, channelSums, loadChannels } from '@/lib/portal/pricing';
import { channelTermsShort } from '@/lib/portal/terms';

const fmt = (v: number) => v.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

/** Каналы сбыта: статьи, из которых складывается цена канала, и калькулятор «заложить % в цену». */
export default async function ChannelsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const channels = await loadChannels(sql, user.tenant_id, false);
  const usage = await sql`
    select price_type_id, count(*)::int as n from contracts
    where tenant_id = ${user.tenant_id} and active and price_type_id is not null group by price_type_id`;
  const contractsBy = new Map(usage.map((u) => [u.price_type_id as string, u.n as number]));

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Каналы и расчёт цены</h1>
          <p className="muted" style={{ margin: 0, maxWidth: 820 }}>
            У канала два вида статей. <strong>Надбавка к БЦЗ</strong> — завод добавляет к своей цене (доставка, отсрочка): +% к базовой.
            <strong> Заложить в цену</strong> — доля будущей цены, которую заберёт покупатель или его условия (скидка в накладной, KPI кредит-нотой, условия сети, логистика сети):
            цена = (БЦЗ + надбавки) ÷ (1 − сумма заложенных %), а не «+%», иначе завод уйдёт в минус.
          </p>
        </div>
        <Link className="btn primary" href="/manager/products/channels/new">Новый канал</Link>
      </div>
      <Flash ok={sp.ok} error={sp.err} />

      <section className="card flush">
        {channels.length === 0 ? <Empty>Каналов нет — добавьте первый.</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead>
              <tr>
                <th>Канал</th>
                <th className="num">Надбавки</th>
                <th className="num">Заложено в цену</th>
                <th className="num">в т.ч. в накладной</th>
                <th className="num" title="Пример: базовая цена завода 100 ₸">Из БЦЗ 100 ₸: прайс</th>
                <th className="num">в накладной</th>
                <th className="hide-sm">Тип цен 1С</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {channels.map((c) => {
                const s = channelSums(c.items);
                const p = channelPrice(100, c.items, c.round_to);
                const n = c.price_type_id ? contractsBy.get(c.price_type_id) ?? 0 : 0;
                return (
                  <tr key={c.id} className={c.active ? undefined : 'muted'}>
                    <td className="channel-name">
                      <Link href={`/manager/products/channels/${c.id}`}><strong>{c.code}</strong> {c.name}</Link>
                      {!c.active && <> <span className="badge">отключён</span></>}
                      <div className="small muted">{c.items.map((i) => `${i.name} ${fmt(i.pct)}%${i.kind === 'markup' ? ' (+к БЦЗ)' : i.invoice ? ' (в накл.)' : ''}`).join(' · ') || 'без статей — цена равна БЦЗ'}</div>
                      <div className="small muted">Подбор по договору: {channelTermsShort(c.terms)}</div>
                    </td>
                    <td className="num">{s.markup ? `+${fmt(s.markup)}%` : '—'}</td>
                    <td className="num">{s.share ? `${fmt(s.share)}%` : '—'}</td>
                    <td className="num">{s.invoice ? `${fmt(s.invoice)}%` : '—'}</td>
                    <td className="num"><strong>{fmt(p.list)}</strong></td>
                    <td className="num">{p.invoice !== null ? fmt(p.invoice) : '—'}</td>
                    <td className="hide-sm small">
                      {c.price_type_name
                        ? <>{c.price_type_name}{c.currency ? ` · ${c.currency}` : ''}<div className="muted">договоров: {n}</div></>
                        : <span className="muted">не связан</span>}
                    </td>
                    <td>
                      <form action={toggleChannel}>
                        <input type="hidden" name="id" value={c.id} />
                        <input type="hidden" name="active" value={c.active ? '0' : '1'} />
                        <button className="btn small">{c.active ? 'Отключить' : 'Включить'}</button>
                      </form>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table></div>
        )}
      </section>

      <section className="card">
        <h2>Калькулятор: сколько заложить в цену</h2>
        <p className="small muted" style={{ marginTop: 0 }}>
          Ничего не сохраняет — чтобы прикинуть цену для нового канала или сети. Пример: сеть супермаркетов, коммерческие условия 15%, логистика сети 8%, маркетинг в сети 5%.
        </p>
        <ChannelEditor calc exampleBase={100} items={[
          { name: 'Коммерческие условия сети', pct: 15, kind: 'share' },
          { name: 'Логистика по обслуживанию сети', pct: 8, kind: 'share' },
          { name: 'Маркетинг в сети', pct: 5, kind: 'share' },
        ]} />
      </section>
    </div>
  );
}
