import Link from 'next/link';
import { notFound } from 'next/navigation';
import { crmAddActivity, crmSaveAccount, territoryDelete, territorySave } from '@/app/actions/crm';
import { ConfirmButton } from '@/components/ConfirmButton';
import { CounterpartyHeader, cardInfo } from '@/components/CounterpartyHeader';
import { PlanBar, PlanPct, fmtTons } from '@/components/Plans';
import { Delta, Signals } from '@/components/Sales';
import { kpiOf, monthElapsed, planRows, ratio, sellinPlanOf } from '@/lib/portal/plans';
import { Empty, Flash, OrderBadge } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtDate, fmtDateTime, fmtInt, fmtMoney, fmtMoneyRound, toCents, todayKz } from '@/lib/money';
import {
  ACTIVITY_KINDS, ACTIVITY_LABEL, CANDIDATE_STAGES, CLIENT_STAGES, defaultMonth, monthLabel, parseMonth, salesRows, STAGE_LABEL, territoryHistory,
} from '@/lib/portal/crm';

export default async function SalesClientCard({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const user = await requireManager();
  const sql = db();
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const month = parseMonth(sp.m) ?? (await defaultMonth(sql, user.tenant_id));
  const [r] = await salesRows(sql, user.tenant_id, month, id);
  const info = await cardInfo(sql, user.tenant_id, id);
  if (!r || !info) notFound();

  const [history, activities, orders, managers] = await Promise.all([
    territoryHistory(sql, user.tenant_id, id, month, r.currency),
    sql`select a.*, p.full_name from crm_activities a left join profiles p on p.user_id = a.created_by
        where a.counterparty_id = ${id} order by a.created_at desc limit 50`,
    sql`select number, order_date, status, total, currency from orders where counterparty_id = ${id} and status <> 'draft'
        order by created_at desc limit 8`,
    sql`select user_id, full_name from profiles where tenant_id = ${user.tenant_id} and role in ('manager', 'admin') and active order by full_name`,
  ]);
  const [acc] = await sql`select owner_user_id from crm_accounts where counterparty_id = ${id}`;
  const edit = parseMonth(sp.edit) ?? month;
  const editRow = history.find((h) => h.month === edit);
  const maxAkb = Math.max(...history.map((h) => Math.max(h.akb ?? 0, h.okb ?? 0)), 0);
  const today = todayKz();
  const back = `/manager/sales/client/${id}?m=${month.slice(0, 7)}`;
  const plan = r.is_client ? (await planRows(sql, user.tenant_id, month, id)).rows[0] ?? null : null;
  const expected = monthElapsed(month);
  const soPct = plan?.sellout_plan != null ? ratio(toCents(plan.sellout_fact), toCents(plan.sellout_plan)) : null;

  return (
    <div className="stack">
      <CounterpartyHeader sql={sql} tenantId={user.tenant_id} info={info} aside={<Signals items={r.signals} limit={5} />} />
      <Flash ok={sp.ok} error={sp.err} />

      {r.is_client && <div className="tiles">
        <div className="tile">
          <div className="label">АКБ за {monthLabel(month)}</div>
          <div className="value">{fmtInt(r.akb)} <Delta now={r.akb} prev={r.akb_prev} /></div>
          <div className="hint">{r.source === 'sellout' ? 'по загруженному sell-out' : r.akb !== null ? 'внесено менеджером' : 'нет данных'}</div>
        </div>
        <div className="tile">
          <div className="label">Средняя продажа в точку</div>
          <div className="value">{r.avg !== null ? fmtMoneyRound(r.avg, r.currency) : '—'} <Delta now={r.avg} prev={r.avg_prev} /></div>
          <div className="hint">{r.sellout !== null ? `sell-out ${fmtMoneyRound(r.sellout, r.currency)}` : 'нет суммы sell-out'}</div>
        </div>
        <div className="tile">
          <div className="label">Покрытие ОКБ</div>
          <div className="value">{r.coverage !== null ? `${r.coverage.toLocaleString('ru-RU')}%` : '—'}</div>
          <div className="hint">{r.okb !== null ? `${fmtInt(r.akb)} из ${fmtInt(r.okb)} точек` : 'ОКБ не указана'}</div>
        </div>
        <div className="tile">
          <div className="label">Отгружено фабрикой</div>
          <div className="value">{fmtMoneyRound(r.shipped, r.currency)}</div>
          <div className="hint">заказов за месяц: {r.orders_month}{r.last_order && ` · последний ${fmtDate(r.last_order)}`}</div>
        </div>
        <div className={`tile ${r.overdue && toCents(r.overdue) > 0n ? 'bad' : ''}`}>
          <div className="label">Долг / просрочено</div>
          <div className="value" style={{ fontSize: 18 }}>{fmtMoneyRound(r.debt, r.currency)}</div>
          <div className="hint">просрочено: {fmtMoneyRound(r.overdue, r.currency)}</div>
        </div>
      </div>}
      {plan && (
        <section className="card">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h2 style={{ margin: 0 }}>План и KPI за {monthLabel(month)}</h2>
            <Link href={`/manager/sales/plans?m=${month.slice(0, 7)}`} className="small">Изменить план →</Link>
          </div>
          <div className="tiles" style={{ marginTop: 12 }}>
            <div className="tile">
              <div className="label">Sell-in, т</div>
              <div className="value">{fmtTons(plan.sellin_fact)} <span className="small muted">из {fmtTons(sellinPlanOf(plan))}</span></div>
              <div className="hint"><PlanPct value={ratio(plan.sellin_fact, sellinPlanOf(plan))} expected={expected} /> {plan.sellin_plan === null && plan.sellin_auto !== null ? 'план по правилу «прошлый год +%»' : 'закупка у фабрики'}</div>
              <PlanBar value={ratio(plan.sellin_fact, sellinPlanOf(plan))} expected={expected} />
            </div>
            <div className="tile">
              <div className="label">АКБ, точек</div>
              <div className="value">{fmtInt(plan.akb_fact)} <span className="small muted">из {fmtInt(plan.akb_plan)}</span></div>
              <div className="hint"><PlanPct value={ratio(plan.akb_fact, plan.akb_plan)} expected={expected} /> развитие клиентской базы</div>
              <PlanBar value={ratio(plan.akb_fact, plan.akb_plan)} expected={expected} />
            </div>
            <div className="tile">
              <div className="label">Sell-out</div>
              <div className="value">{plan.sellout_fact !== null ? fmtMoneyRound(plan.sellout_fact, plan.currency) : '—'}</div>
              <div className="hint"><PlanPct value={soPct} expected={expected} /> из {plan.sellout_plan !== null ? fmtMoneyRound(plan.sellout_plan, plan.currency) : '—'}</div>
              <PlanBar value={soPct} expected={expected} />
            </div>
            <div className="tile">
              <div className="label">Сводный KPI</div>
              <div className="value"><PlanPct value={kpiOf(plan)} expected={expected} /></div>
              <div className="hint">среднее выполнение по показателям с планом</div>
            </div>
          </div>
        </section>
      )}
      {!r.is_client && (
        <div className="alert info">
          Кандидат: оценка и анкета — во вкладке «Оценка и анкета». Клиентом он станет, когда фабрика подпишет договор
          (вкладка «Документы и доступ»: выдать доступ к порталу → составить договор → подписывает клиент, затем фабрика). После этого 1С заберёт его через обмен.
        </div>
      )}

      <div className="grid-2">
        <section className="card" id="next">
          <h2>{r.is_client ? 'Работа с клиентом' : 'Работа с кандидатом'}</h2>
          <form action={crmSaveAccount} className="stack" style={{ gap: 12 }}>
            <input type="hidden" name="counterparty_id" value={id} />
            <div className="form-grid">
              <label className="field">Этап
                <select name="stage" defaultValue={r.stage}>{(r.is_client ? CLIENT_STAGES : [...CANDIDATE_STAGES, 'declined' as const]).map((s) => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}</select>
              </label>
              <label className="field">Территория<input name="territory" defaultValue={r.territory ?? ''} placeholder="Алматы и область" /></label>
              <label className="field">Ответственный
                <select name="owner_user_id" defaultValue={acc?.owner_user_id ?? ''}>
                  <option value="">—</option>
                  {managers.map((m) => <option key={m.user_id} value={m.user_id}>{m.full_name}</option>)}
                </select>
              </label>
            </div>
            <div className="form-grid">
              <label className="field" style={{ gridColumn: 'span 2' }}>Следующий шаг
                <input name="next_action" defaultValue={r.next_action ?? ''} placeholder="Позвонить по плану на январь, предложить новинку" />
              </label>
              <label className="field">Когда<input type="date" name="next_action_date" defaultValue={r.next_action_date ?? ''} /></label>
            </div>
            {r.next_action_date && r.next_action_date < today && <div className="alert bad">Срок шага прошёл {fmtDate(r.next_action_date)}. Отметьте результат справа или перенесите дату.</div>}
            <div><button className="btn primary">Сохранить</button></div>
          </form>
        </section>

        <section className="card">
          <h2>Записать касание</h2>
          <form action={crmAddActivity} className="stack" style={{ gap: 10 }}>
            <input type="hidden" name="counterparty_id" value={id} />
            <div className="row">
              <select name="kind" defaultValue="call">{ACTIVITY_KINDS.map((k) => <option key={k} value={k}>{ACTIVITY_LABEL[k]}</option>)}</select>
              {r.next_action && (
                <label className="row small" style={{ gap: 6 }}><input type="checkbox" name="done" value="1" /> Шаг «{r.next_action}» выполнен</label>
              )}
            </div>
            <textarea name="body" placeholder="О чём договорились, что мешает, что пообещали" />
            <div><button className="btn">Записать</button></div>
          </form>
          <h2 style={{ marginTop: 20 }}>Журнал</h2>
          {activities.length === 0 ? <p className="muted small">Записей пока нет.</p> : (
            <ul className="timeline">
              {activities.map((a) => (
                <li key={a.id}>
                  <div className="small muted">{fmtDateTime(a.created_at)} · {ACTIVITY_LABEL[a.kind] ?? a.kind}{a.full_name && ` · ${a.full_name}`}</div>
                  <div style={{ whiteSpace: 'pre-wrap' }}>{a.kind === 'task_done' ? `✓ ${a.body}` : a.body}</div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {r.is_client && <>
      <section className="card flush" id="stats">
        <h2>Территория по месяцам</h2>
        <div className="hbars" role="img" aria-label="АКБ по месяцам">
          {history.map((h) => (
            <div key={h.month} className="hbar" title={`${monthLabel(h.month)}: АКБ ${fmtInt(h.akb)}${h.okb !== null ? `, ОКБ ${fmtInt(h.okb)}` : ''}`}>
              <div className="hbar-plot">
                {h.okb !== null && <span className="okb" style={{ height: `${maxAkb ? (h.okb / maxAkb) * 100 : 0}%` }} />}
                {h.akb !== null && <span className="akb" style={{ height: `${maxAkb ? Math.max(1, (h.akb / maxAkb) * 100) : 0}%` }} />}
              </div>
              <div className="hbar-val small">{h.akb !== null ? fmtInt(h.akb) : ''}</div>
              <div className="hbar-label small muted">{monthLabel(h.month, true)}</div>
            </div>
          ))}
        </div>
        <div className="small muted row" style={{ padding: '0 20px 8px', gap: 14 }}>
          <span><span className="key akb" /> АКБ</span><span><span className="key okb" /> ОКБ (все точки)</span>
        </div>
        <div className="table-wrap"><table className="data">
          <thead><tr><th>Месяц</th><th className="num">ОКБ</th><th className="num">АКБ</th><th className="num hide-sm">Покрытие</th>
            <th className="num">Sell-out</th><th className="num">В точку</th><th className="num hide-sm">Отгружено</th><th /></tr></thead>
          <tbody>
            {[...history].reverse().map((h) => (
              <tr key={h.month} className={h.month === month ? 'current' : undefined}>
                <td>{monthLabel(h.month)}{h.source === 'sellout' && <> <span className="badge info">sell-out</span></>}
                  {h.comment && <div className="small muted">{h.comment}</div>}</td>
                <td className="num">{fmtInt(h.okb)}</td>
                <td className="num">{fmtInt(h.akb)}</td>
                <td className="num hide-sm">{h.coverage !== null ? `${h.coverage.toLocaleString('ru-RU')}%` : '—'}</td>
                <td className="num">{fmtMoneyRound(h.sellout, r.currency)}</td>
                <td className="num">{h.avg !== null ? fmtMoneyRound(h.avg, r.currency) : '—'}</td>
                <td className="num hide-sm">{h.shipped ? fmtMoneyRound(h.shipped, r.currency) : '—'}</td>
                <td className="num"><Link href={`${back}&edit=${h.month.slice(0, 7)}#stats-form`} className="small">{h.akb !== null ? 'изменить' : 'внести'}</Link></td>
              </tr>
            ))}
          </tbody>
        </table></div>
        <form action={territorySave} id="stats-form" className="stack" style={{ gap: 10, padding: 20, borderTop: '1px solid var(--line)' }}>
          <strong>Показатели за месяц</strong>
          <input type="hidden" name="counterparty_id" value={id} />
          <div className="form-grid">
            <label className="field">Месяц<input type="month" name="month" defaultValue={edit.slice(0, 7)} required /></label>
            <label className="field">ОКБ — все точки территории<input name="okb" inputMode="numeric" defaultValue={editRow?.okb ?? ''} /></label>
            <label className="field">АКБ — активные точки<input name="akb" inputMode="numeric" defaultValue={editRow?.akb ?? ''} required /></label>
            <label className="field">Sell-out за месяц, {r.currency}<input name="sellout_amount" inputMode="decimal" defaultValue={editRow?.sellout ?? ''} /></label>
          </div>
          <label className="field">Комментарий<input name="comment" defaultValue={editRow?.comment ?? ''} placeholder="Источник: отчёт дистрибьютора от 05.12" /></label>
          <div className="row">
            <button className="btn primary">Сохранить</button>
            <span className="small muted">Повторный ввод за тот же месяц заменяет значения. Если за месяц загружен sell-out, АКБ и сумма берутся из него.</span>
          </div>
        </form>
        {editRow?.akb !== null && editRow?.source === 'manual' && (
          <form action={territoryDelete} style={{ padding: '0 20px 20px' }}>
            <input type="hidden" name="counterparty_id" value={id} />
            <input type="hidden" name="month" value={edit.slice(0, 7)} />
            <ConfirmButton className="btn small danger" tone="danger" title={`Удалить показатели за ${monthLabel(edit)}?`} confirmLabel="Удалить">
              Удалить показатели за {monthLabel(edit)}
            </ConfirmButton>
          </form>
        )}
      </section>

      <section className="card flush">
        <h2>Последние заказы</h2>
        {orders.length === 0 ? <Empty>Заказов ещё не было.</Empty> : (
          <div className="table-wrap"><table className="data">
            <tbody>
              {orders.map((o) => (
                <tr key={o.number}>
                  <td><Link href={`/manager/orders/${o.number}`}>{o.number}</Link><div className="small muted">{fmtDate(o.order_date)}</div></td>
                  <td><OrderBadge status={o.status} /></td>
                  <td className="num">{fmtMoney(String(o.total), o.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>
      </>}
    </div>
  );
}
