import Link from 'next/link';
import {
  closePortalContractAction, createPortalContractAction, publishChannelPricesAction, updatePortalContractAction,
} from '@/app/actions/manual';
import { ConfirmButton } from '@/components/ConfirmButton';
import { Empty, Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtDate, fmtMoney, todayKz } from '@/lib/money';
import { loadChannels } from '@/lib/portal/pricing';

// Подключение клиента без 1С: цены в каталоге, договор, доступ.
export default async function ManualSetupPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const t = user.tenant_id;
  const today = todayKz();

  const [channels, priceTypes, counterparties, contracts] = await Promise.all([
    loadChannels(sql, t),
    sql`select pt.id, pt.name, pt.currency, pt.guid_1c,
               (select count(distinct product_id)::int from prices p where p.price_type_id = pt.id) as items,
               (select max(valid_from) from prices p where p.price_type_id = pt.id) as last_from
        from price_types pt where pt.tenant_id = ${t}
        order by (pt.guid_1c like 'portal:%') desc, pt.name`,
    sql`select cp.id, cp.name, cp.bin,
               (select count(*)::int from profiles p where p.counterparty_id = cp.id and p.active) as users,
               (select count(*)::int from contracts c where c.counterparty_id = cp.id and c.active) as contracts
        from counterparties cp where cp.tenant_id = ${t} and not cp.deleted and cp.client_since is not null and not coalesce(cp.sales_excluded, false)
        order by cp.name`,
    sql`select c.id, c.number, c.contract_date, c.currency, c.price_type_id, c.payment_delay_days, c.credit_limit, c.guid_1c,
               cp.id as counterparty_id, cp.name as counterparty, pt.name as price_type,
               (select count(*)::int from profiles p where p.counterparty_id = cp.id and p.active) as users
        from contracts c join counterparties cp on cp.id = c.counterparty_id
        left join price_types pt on pt.id = c.price_type_id
        where c.tenant_id = ${t} and c.active
          and (c.guid_1c like 'portal:%' or exists (select 1 from profiles p where p.counterparty_id = cp.id and p.active))
        order by cp.name, c.number`,
  ]);
  const ptOptions = priceTypes.filter((p) => Number(p.items) > 0);

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Подключение клиента</h1>
          <p className="muted" style={{ margin: 0 }}>Пока договоры и цены не приходят из 1С, заведите их здесь. Три шага, по порядку.</p>
        </div>
        <Link href="/manager/manual" className="btn small">← Ручной обмен</Link>
      </div>
      <Flash ok={sp.ok} error={sp.err} />

      <section className="card">
        <h2>1. Цены в каталоге</h2>
        <p className="small muted">
          Цены канала из «Товары → Каналы и расчёт цены» становятся типом цен «Портал: К… ». Клиент видит цену в накладной канала.
          Попадают только позиции прайса, связанные с товаром из отчёта 1С (<Link href="/manager/products/match">«Товары → Сверка с отчётом 1С»</Link>) — так ассортимент в заказах совпадает с отчётом; остальные из каталога убираются. После изменения БЦЗ, канала или связей опубликуйте снова.
        </p>
        {channels.length === 0 ? <Empty>Нет каналов. <Link href="/manager/products/channels">Настроить каналы</Link></Empty> : (
          <form action={publishChannelPricesAction} className="form-grid">
            <label className="field">Канал
              <select name="channel_id" required defaultValue="">
                <option value="" disabled>Выберите</option>
                {channels.map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
              </select>
            </label>
            <label className="field">Действуют с<input type="date" name="valid_from" required defaultValue={today} /></label>
            <div><button className="btn primary">Опубликовать цены</button></div>
          </form>
        )}
        {priceTypes.length > 0 && (
          <div className="table-wrap" style={{ marginTop: 12 }}><table className="data">
            <thead><tr><th>Тип цен</th><th className="num">Позиций</th><th className="hide-sm">Последние цены с</th></tr></thead>
            <tbody>
              {priceTypes.map((p) => (
                <tr key={p.id}>
                  <td>{p.name} <span className="muted small">{p.currency}</span>{String(p.guid_1c).startsWith('portal:') ? '' : <span className="badge">из 1С</span>}</td>
                  <td className="num">{p.items}</td>
                  <td className="hide-sm">{p.last_from ? fmtDate(p.last_from) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>

      <section className="card">
        <h2>2. Договор</h2>
        <p className="small muted">
          В списке — клиенты (кандидат становится клиентом после подписания договора портала). Номер и дата — как в 1С. Отсрочка 0 — предоплата. Лимит пусто — без лимита. При превышении лимита или просрочке
          заказ не блокируется, а уходит вам на согласование.
        </p>
        {ptOptions.length === 0 ? <Empty>Сначала опубликуйте цены (шаг 1).</Empty> : (
          <form action={createPortalContractAction} className="form-grid">
            <label className="field">Контрагент
              <select name="counterparty_id" required defaultValue="">
                <option value="" disabled>Выберите</option>
                {counterparties.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}{c.bin ? ` · ${c.bin}` : ''}{c.contracts ? ` · договоров: ${c.contracts}` : ''}</option>
                ))}
              </select>
            </label>
            <label className="field">№ договора<input name="number" required maxLength={100} /></label>
            <label className="field">Дата<input type="date" name="contract_date" /></label>
            <label className="field">Валюта
              <select name="currency" defaultValue="KZT">
                {['KZT', 'USD', 'RUB', 'CNY'].map((c) => <option key={c}>{c}</option>)}
              </select>
            </label>
            <label className="field">Тип цен
              <select name="price_type_id" required defaultValue="">
                <option value="" disabled>Выберите</option>
                {ptOptions.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.currency}</option>)}
              </select>
            </label>
            <label className="field">Отсрочка, дней<input name="payment_delay_days" inputMode="numeric" defaultValue="0" /></label>
            <label className="field">Кредитный лимит<input name="credit_limit" inputMode="decimal" placeholder="без лимита" /></label>
            <div><button className="btn primary">Завести договор</button></div>
          </form>
        )}
      </section>

      <section className="card flush">
        <h2>3. Доступ и действующие договоры</h2>
        <p className="small muted" style={{ padding: '0 18px', margin: 0 }}>
          Доступ выдаётся на карточке клиента, вкладка «Документы и доступ»: email сотрудника клиента и роль (владелец, закупщик, бухгалтер).
          Входит по коду, который приходит на этот email.
        </p>
        {contracts.length === 0 ? <Empty>Договоров на портале пока нет.</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Клиент и договор</th><th className="hide-sm">Условия</th><th>Доступ</th><th /></tr></thead>
            <tbody>
              {contracts.map((c) => {
                const portal = String(c.guid_1c).startsWith('portal:');
                return (
                  <tr key={c.id}>
                    <td>
                      {c.counterparty}
                      <div className="small muted">№ {c.number}{c.contract_date ? ` от ${fmtDate(c.contract_date)}` : ''} · {c.currency} {portal ? '' : '· из 1С'}</div>
                    </td>
                    <td className="hide-sm small">
                      {c.price_type ?? <span className="badge bad">нет типа цен</span>}
                      <div className="muted">{c.payment_delay_days ? `отсрочка ${c.payment_delay_days} дн.` : 'предоплата'} · {c.credit_limit === null ? 'без лимита' : `лимит ${fmtMoney(c.credit_limit, c.currency)}`}</div>
                    </td>
                    <td>
                      {c.users > 0 ? <span className="badge ok">{c.users} польз.</span> : <span className="badge warn">нет</span>}
                      <div className="small"><Link href={`/manager/sales/client/${c.counterparty_id}/documents`}>{c.users > 0 ? 'Пользователи' : 'Выдать доступ'}</Link></div>
                    </td>
                    <td>
                      {portal && (
                        <details className="act">
                          <summary className="btn small">Изменить</summary>
                          <form action={updatePortalContractAction} className="form-grid">
                            <input type="hidden" name="contract_id" value={c.id} />
                            <label className="field">Тип цен
                              <select name="price_type_id" required defaultValue={c.price_type_id ?? ''}>
                                {ptOptions.filter((p) => p.currency === c.currency).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                              </select>
                            </label>
                            <label className="field">Отсрочка, дней<input name="payment_delay_days" inputMode="numeric" defaultValue={String(c.payment_delay_days)} /></label>
                            <label className="field">Кредитный лимит<input name="credit_limit" inputMode="decimal" placeholder="без лимита" defaultValue={c.credit_limit ?? ''} /></label>
                            <div className="row">
                              <button className="btn primary">Сохранить</button>
                              <ConfirmButton className="btn small" tone="danger" confirmLabel="Закрыть договор" title="Закрыть договор?"
                                formAction={closePortalContractAction}
                                message={<>№ {c.number}, {c.counterparty}. Клиент больше не сможет заказывать по нему; заказы и документы останутся.</>}>
                                Закрыть
                              </ConfirmButton>
                            </div>
                          </form>
                        </details>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table></div>
        )}
      </section>
    </div>
  );
}
