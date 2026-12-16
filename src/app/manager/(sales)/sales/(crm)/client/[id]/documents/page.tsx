import Link from 'next/link';
import { notFound } from 'next/navigation';
import { createUser, managerRemoveFile, managerUploadFile } from '@/app/actions/manager';
import { AgreementsTable } from '@/components/Agreements';
import { ContractsTable, CreateContractForm, SealForm } from '@/components/Contracts';
import { FilesTable, UploadForm } from '@/components/CounterpartyFiles';
import { UsersTable } from '@/components/UsersTable';
import { Empty, Flash, OrderBadge } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtDate, fmtDateTime, fmtMoney } from '@/lib/money';
import { listAgreements } from '@/lib/portal/agreements';
import { imageDataUri, listDrafts } from '@/lib/portal/contracts';
import { COMPANY_SECTIONS, listCounterpartyFiles } from '@/lib/portal/profile';
import { counterpartyDelete, onecRetryCounterparty } from '@/app/actions/crm';
import { ConfirmButton } from '@/components/ConfirmButton';
import { deleteCheck } from '@/lib/portal/crm';
import { createPortalContractAction } from '@/app/actions/manual';
import { CounterpartyHeader, cardInfo } from '@/components/CounterpartyHeader';

/** Вкладка «Документы и доступ» единой карточки: договоры 1С и портала, взаиморасчёты, доступ, анкета компании, файлы. */
export default async function ClientCard({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const user = await requireManager();
  const sql = db();
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [cp] = await sql`select * from counterparties where id = ${id} and tenant_id = ${user.tenant_id}`;
  const info = await cardInfo(sql, user.tenant_id, id);
  if (!cp || !info) notFound();
  const contracts = await sql`
    select c.*, pt.name as price_type_name, b.debt, b.overdue, b.advance, b.as_of
    from contracts c
    left join price_types pt on pt.id = c.price_type_id
    left join balances b on b.contract_id = c.id
    where c.counterparty_id = ${id} order by c.active desc, c.contract_date desc nulls last`;
  const users = await sql`
    select p.user_id, p.full_name, p.position, p.email, p.phone, p.role, p.client_role, p.active,
           (select max(last_seen_at) from sessions s where s.user_id = p.user_id) as last_seen
    from profiles p where p.counterparty_id = ${id} order by p.active desc, p.full_name`;
  const orders = await sql`
    select number, order_date, status, total, currency from orders
    where counterparty_id = ${id} order by created_at desc limit 10`;
  const [anketa] = await sql`
    select cpp.*, u.full_name as updated_by_name from counterparty_profiles cpp
    left join profiles u on u.user_id = cpp.updated_by
    where cpp.counterparty_id = ${id}`;
  const files = await listCounterpartyFiles(sql, user.tenant_id, id);
  const agreements = await listAgreements(sql, user.tenant_id, id);
  const back = `/manager/sales/client/${id}/documents`;
  const drafts = await listDrafts(sql, user.tenant_id, id);
  const [seal, stamp] = await Promise.all([imageDataUri(sql, user.tenant_id, anketa?.sign_file_id), imageDataUri(sql, user.tenant_id, anketa?.stamp_file_id)]);
  const openDraft = drafts.some((d) => d.status === 'draft' || d.status === 'client_signed');
  // Договор с условиями (тип цен, отсрочка, лимит) — без него каталог пустой. Пока 1С не подключена, заводится здесь.
  const hasActive = contracts.some((c) => c.active);
  const signed = drafts.find((d) => d.status === 'signed');
  const priceTypes = hasActive ? [] : await sql`
    select pt.id, pt.name, pt.currency from price_types pt
    where pt.tenant_id = ${user.tenant_id} and exists (select 1 from prices p where p.price_type_id = pt.id)
    order by (pt.guid_1c like 'portal:%') desc, pt.name`;
  const del = await deleteCheck(sql, user.tenant_id, id);
  const signedDate = signed?.factory_signed_at
    ? new Date(signed.factory_signed_at as Date).toLocaleDateString('sv-SE', { timeZone: 'Asia/Almaty' }) : '';

  return (
    <div className="stack">
      <CounterpartyHeader sql={sql} tenantId={user.tenant_id} info={info} />
      {(cp.bin || cp.country) && <p className="muted small" style={{ margin: 0 }}>{[cp.bin && `БИН ${cp.bin}`, cp.country].filter(Boolean).join(' · ')}</p>}
      {!info.is_client && (
        <div className="alert info">
          Кандидат становится клиентом после подписания договора: 1) выдайте доступ к порталу руководителю компании (роль «владелец») — он видит чек-лист: анкета, подпись и печать, договор;
          2) составьте договор ниже: тип и условия работы; 3) клиент подписывает; 4) подписывает фабрика. Тип цен портал подбирает по условиям сам (иначе назначаете вы на странице договора) — и у клиента открывается каталог.
        </div>
      )}
      {info.is_client && !cp.guid_1c && (
        <div className={`alert ${cp.onec_error ? 'bad' : 'warn'}`}>
          {cp.onec_error ? <>1С не смогла создать контрагента: {cp.onec_error}. Исправьте реквизиты в анкете клиента и повторите.</>
            : <>Клиент заведён на портале и ждёт создания в 1С: 1С заберёт его при следующем обмене (каждые 2 минуты). Каталог и заказы открываются, когда договор на портале подписан и назначен тип цен (или пришёл договор из 1С).</>}
          {cp.onec_error && (
            <form action={onecRetryCounterparty} style={{ marginTop: 8 }}>
              <input type="hidden" name="counterparty_id" value={id} />
              <button className="btn small">Повторить передачу в 1С</button>
            </form>
          )}
        </div>
      )}
      <Flash ok={sp.ok} error={sp.err} />

      <section className="card flush">
        <h2>Договоры с условиями и взаиморасчёты</h2>
        {contracts.length === 0 ? <Empty>Договоров с условиями нет — без них контрагент не видит каталог. {info.is_client ? 'Заведите условия договора ниже или дождитесь договора из 1С.' : 'Сначала договор на портале подписывают клиент и фабрика.'}</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Договор</th><th className="hide-sm">Тип цен</th><th className="num">Лимит</th><th className="num">Долг</th><th className="num">Просрочено</th><th className="hide-sm">Сальдо на</th></tr></thead>
            <tbody>
              {contracts.map((c) => (
                <tr key={c.id} style={c.active ? undefined : { opacity: .55 }}>
                  <td>{c.number}{!c.active && <> <span className="badge">не действует</span></>}<div className="small muted">{c.currency} · от {fmtDate(c.contract_date)} · отсрочка {c.payment_delay_days} дн.{c.incoterms && ` · ${c.incoterms}`}</div></td>
                  <td className="hide-sm">{c.price_type_name ?? <span className="badge warn">не задан</span>}</td>
                  <td className="num">{c.credit_limit ? fmtMoney(String(c.credit_limit), c.currency) : '—'}</td>
                  <td className="num">{c.debt !== null ? fmtMoney(String(c.debt), c.currency) : '—'}</td>
                  <td className="num" style={Number(c.overdue) > 0 ? { color: 'var(--bad)', fontWeight: 600 } : undefined}>{c.overdue !== null ? fmtMoney(String(c.overdue), c.currency) : '—'}</td>
                  <td className="hide-sm small muted">{c.as_of ? fmtDateTime(c.as_of) : 'нет данных'}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
        {info.is_client && !hasActive && (
          <div style={{ padding: 20 }}>
            <strong className="small">Условия вручную — если договор не составлялся на портале</strong>
            <p className="small muted" style={{ margin: '4px 0 10px' }}>
              Обычно не нужно: после подписания договора на портале условия и тип цен заводятся сами. Эта форма — для договоров вне портала
              и для валютных договоров с типом цен 1С. Отсрочка 0 — предоплата, лимит пусто — без лимита.
            </p>
            {priceTypes.length === 0 ? <p className="small">Нет типов цен с ценами. Опубликуйте цены канала в <Link href="/manager/manual/setup">«Подключение клиента»</Link> (шаг 1).</p> : (
              <form action={createPortalContractAction} className="form-grid">
                <input type="hidden" name="counterparty_id" value={id} />
                <input type="hidden" name="back" value={back} />
                <label className="field">№ договора<input name="number" required maxLength={100} defaultValue={signed?.number ?? ''} /></label>
                <label className="field">Дата<input type="date" name="contract_date" defaultValue={signedDate} /></label>
                <label className="field">Валюта
                  <select name="currency" defaultValue="KZT">
                    {['KZT', 'USD', 'RUB', 'CNY'].map((c) => <option key={c}>{c}</option>)}
                  </select>
                </label>
                <label className="field">Тип цен
                  <select name="price_type_id" required defaultValue="">
                    <option value="" disabled>Выберите</option>
                    {priceTypes.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.currency}</option>)}
                  </select>
                </label>
                <label className="field">Отсрочка, дней<input name="payment_delay_days" inputMode="numeric" defaultValue="0" /></label>
                <label className="field">Кредитный лимит<input name="credit_limit" inputMode="decimal" placeholder="без лимита" /></label>
                <div><button className="btn primary">Завести условия</button></div>
              </form>
            )}
          </div>
        )}
      </section>

      <section className="card flush">
        <h2>Договор на портале</h2>
        <ContractsTable rows={drafts as never} />
        <div className="grid-2" style={{ padding: 20, alignItems: 'start' }}>
          {openDraft ? <p className="muted small">Неподписанный договор уже есть — откройте его, чтобы подписать или отменить.</p> : <CreateContractForm counterpartyId={id} />}
          <div className="stack" style={{ gap: 6 }}>
            <strong className="small">Подпись и печать клиента</strong>
            <SealForm sign={seal} stamp={stamp} counterpartyId={id} />
          </div>
        </div>
      </section>

      <div className="grid-2">
        <section className="card">
          <h2>Анкета компании</h2>
          {!anketa ? <p className="muted">Контрагент ещё не заполнил анкету в профиле.</p> : (
            <div className="stack" style={{ gap: 14 }}>
              {COMPANY_SECTIONS.map((s) => (
                <div key={s.title}>
                  <div className="small muted" style={{ fontWeight: 600, marginBottom: 4 }}>{s.title}</div>
                  <table className="data"><tbody>
                    {s.fields.map((f) => (
                      <tr key={f.key}><td className="muted small" style={{ width: '40%' }}>{f.label}</td><td>{anketa[f.key] || <span className="muted">—</span>}</td></tr>
                    ))}
                  </tbody></table>
                </div>
              ))}
              <div className="small muted">Изменено {fmtDateTime(anketa.updated_at)}{anketa.updated_by_name && ` · ${anketa.updated_by_name}`}</div>
            </div>
          )}
        </section>
        <section className="card flush">
          <h2>Файлы</h2>
          <p className="muted small" style={{ padding: '0 20px', margin: '6px 0 12px' }}>Договоры и доп. соглашения. Контрагент видит их в профиле.</p>
          <FilesTable files={files as never} back={back} hidden={{ counterparty_id: id }} removeAction={managerRemoveFile} canDelete={() => true} />
          <UploadForm action={managerUploadFile} back={back} hidden={{ counterparty_id: id }} />
        </section>
      </div>

      <div className="grid-2">
        <section className="card flush">
          <h2>Доступ к порталу</h2>
          <UsersTable users={users as never} back={back} canEdit selfId={user.user_id} />
          <form action={createUser} className="stack" style={{ gap: 10, padding: 20, borderTop: '1px solid var(--line)' }}>
            <strong>Добавить сотрудника контрагента</strong>
            <input type="hidden" name="counterparty_id" value={id} />
            <div className="form-grid">
              <label className="field">ФИО<input name="full_name" required /></label>
              <label className="field">Email (для входа)<input name="email" type="email" required /></label>
              <label className="field">Телефон<input name="phone" type="tel" /></label>
              <label className="field">Роль
                <select name="client_role" defaultValue="buyer">
                  <option value="buyer">Закупщик</option>
                  <option value="owner">Руководитель</option>
                  <option value="accountant">Бухгалтер</option>
                </select>
              </label>
            </div>
            <div><button className="btn primary">Добавить</button></div>
          </form>
        </section>
        <section className="card flush">
          <h2>Последние заказы</h2>
          {orders.length === 0 ? <Empty>Заказов нет.</Empty> : (
            <div className="table-wrap"><table className="data"><tbody>
              {orders.map((o) => (
                <tr key={o.number}>
                  <td><Link href={`/manager/orders/${o.number}`}>{o.number}</Link><div className="small muted">{fmtDate(o.order_date)}</div></td>
                  <td><OrderBadge status={o.status} /></td>
                  <td className="num">{fmtMoney(String(o.total), o.currency)}</td>
                </tr>
              ))}
            </tbody></table></div>
          )}
        </section>
      </div>

      <section className="card flush">
        <h2>Соглашения о скидках</h2>
        <AgreementsTable rows={agreements} base="/manager/agreements" />
      </section>

      {del && (
        <section className="card">
          <h2 style={{ marginTop: 0 }}>Удалить контрагента</h2>
          <p className="muted" style={{ marginTop: 0 }}>
            Для дублей и ошибочных записей. Контрагент пропадёт из воронки, справочника и списков; договоры, документы и журнал сохраняются —
            вернуть можно в «Справочники → Контрагенты → Удалённые».
          </p>
          {del.blockers.length > 0 ? (
            <div className="alert warn">Сейчас удалить нельзя: {del.blockers.join('; ')}.</div>
          ) : (
            <form action={counterpartyDelete}>
              <input type="hidden" name="id" value={id} />
              <ConfirmButton className="btn small" tone="danger" title="Удалить контрагента?"
                message={[`«${info.name}» пропадёт из воронки и справочника.`, ...del.warnings].join(' ')}
                confirmLabel="Удалить">Удалить контрагента</ConfirmButton>
            </form>
          )}
        </section>
      )}
    </div>
  );
}
