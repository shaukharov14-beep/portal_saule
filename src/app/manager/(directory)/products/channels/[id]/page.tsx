import Link from 'next/link';
import { notFound } from 'next/navigation';
import { updateChannel } from '@/app/actions/pricing';
import { ChannelEditor } from '@/components/ChannelEditor';
import { Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { todayKz } from '@/lib/money';
import { loadChannels, type Channel } from '@/lib/portal/pricing';

/** Канал сбыта: код, название, статьи цены, связь с типом цен 1С. id = new — новый канал. */
export default async function ChannelPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const channels = await loadChannels(sql, user.tenant_id, false);
  const isNew = id === 'new';
  const found = channels.find((c) => c.id === id);
  if (!isNew && !found) notFound();
  const ch: Channel = found ?? {
    id: '', code: `К${channels.length + 1}`, name: '', items: [], round_to: 0.01, price_type_id: null, price_type_name: null,
    currency: null, sort: (channels.reduce((m, c) => Math.max(m, c.sort), 0) || 0) + 1, active: true,
  };
  const priceTypes = await sql`select id, name, currency from price_types where tenant_id = ${user.tenant_id} order by name`;
  // Пример — первая позиция ассортимента с действующей базовой ценой.
  const [example] = await sql`
    select i.name, b.price from price_items i
    join lateral (select price from base_prices where item_id = i.id and valid_from <= ${todayKz()} order by valid_from desc limit 1) b on true
    where i.tenant_id = ${user.tenant_id} and i.active order by i.sort, i.name limit 1`;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <div className="small"><Link href="/manager/products/channels">← Каналы</Link></div>
          <h1>{isNew ? 'Новый канал' : `${ch.code} · ${ch.name}`}</h1>
        </div>
      </div>
      <Flash ok={sp.ok} error={sp.err} />

      <form action={updateChannel} className="card stack">
        <input type="hidden" name="id" value={ch.id} />
        <div className="form-grid">
          <label className="field">Код
            <input name="code" defaultValue={ch.code} required maxLength={12} />
          </label>
          <label className="field" style={{ gridColumn: 'span 2' }}>Название и условия
            <input name="name" defaultValue={ch.name} required placeholder="Например, сеть супермаркетов: отсрочка 30 дней + промо" />
          </label>
          <label className="field">Порядок в таблице
            <input name="sort" type="number" defaultValue={ch.sort} />
          </label>
          <label className="field">Тип цен 1С для сверки
            <select name="price_type_id" defaultValue={ch.price_type_id ?? ''}>
              <option value="">— не связан —</option>
              {priceTypes.map((t) => <option key={t.id} value={t.id}>{t.name} · {t.currency}</option>)}
            </select>
          </label>
        </div>
        <p className="small muted" style={{ margin: 0 }}>
          Тип цен 1С задаётся в договоре с контрагентом. Если связать канал с типом цен, в таблице цен видно, где цена в 1С отличается от расчёта.
          Портал цены в 1С не меняет.
        </p>
        <ChannelEditor items={ch.items} roundTo={ch.round_to} exampleBase={example ? Number(example.price) : 100} exampleName={example?.name} />
        <div className="row">
          <button className="btn primary">Сохранить</button>
          <Link href="/manager/products/channels" className="btn">Отмена</Link>
          <span className="small muted">Изменение записывается в журнал цен.</span>
        </div>
      </form>
    </div>
  );
}
