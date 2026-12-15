import { changeExpenseStatus, createExpense, deleteExpense } from '@/app/actions/analytics';
import { ConfirmButton } from '@/components/ConfirmButton';
import { Empty, Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { kzt, num } from '@/lib/fmt';
import { fmtDate, todayKz } from '@/lib/money';
import { EXPENSE_KINDS } from '@/lib/portal/analytics';
import { BONUS_BASE, bonusLabel, readTerms } from '@/lib/portal/terms';

export default async function MarketingExpensesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const sql = db();
  const today = todayKz();
  const year = Number(sp.y) >= 2020 && Number(sp.y) <= 2100 ? Number(sp.y) : Number(today.slice(0, 4));
  const cpFilter = sp.cp && /^[0-9a-f-]{36}$/i.test(sp.cp) ? sp.cp : null;
  const back = `/manager/marketing?y=${year}${cpFilter ? `&cp=${cpFilter}` : ''}`;

  const counterparties = await sql`
    select id, name from counterparties where tenant_id = ${user.tenant_id} and not deleted order by name`;
  const rows = await sql`
    select e.*, c.name as counterparty, p.full_name as author
    from marketing_expenses e
    join counterparties c on c.id = e.counterparty_id
    left join profiles p on p.user_id = e.created_by
    where e.tenant_id = ${user.tenant_id} and e.deleted_at is null
      and e.period_from <= ${`${year}-12-31`} and e.period_to >= ${`${year}-01-01`}
      ${cpFilter ? sql`and e.counterparty_id = ${cpFilter}` : sql``}
    order by e.period_from desc, e.created_at desc`;
  const totals = rows.reduce((a, r) => { a[r.status as 'plan' | 'fact'] += Number(r.amount_kzt); return a; }, { plan: 0, fact: 0 });

  // Бонусы сетей из условий подписанных договоров портала: % от sell-in (продажи фабрики клиенту) или sell-out (продажи с полок) за год.
  const bonusRows = await sql`
    select d.number, d.counterparty_id, d.terms, cp.name as counterparty,
           (select coalesce(sum(h.amount_kzt), 0) from sales_history h
             where h.counterparty_id = d.counterparty_id and h.month between ${`${year}-01-01`} and ${`${year}-12-01`}) as sell_in,
           (select coalesce(sum(l.amount), 0) from sellout_uploads u join sellout_lines l on l.upload_id = u.id
             where u.counterparty_id = d.counterparty_id and u.status = 'done' and u.period_from between ${`${year}-01-01`} and ${`${year}-12-31`}) as sell_out
    from contract_drafts d join counterparties cp on cp.id = d.counterparty_id
    where d.tenant_id = ${user.tenant_id} and d.status = 'signed' and jsonb_array_length(coalesce(d.terms->'bonuses', '[]'::jsonb)) > 0
      ${cpFilter ? sql`and d.counterparty_id = ${cpFilter}` : sql``}
    order by cp.name`;
  const bonuses = bonusRows.map((r) => {
    const t = readTerms(r.terms)!;
    const lines = t.bonuses.map((b) => {
      const base = Number(b.base === 'sell_in' ? r.sell_in : r.sell_out);
      return { ...b, baseAmount: base, accrued: Math.round(base * b.pct) / 100 };
    });
    return { number: r.number as string, counterparty_id: r.counterparty_id as string, counterparty: r.counterparty as string, lines, total: lines.reduce((a, l) => a + l.accrued, 0) };
  });
  const bonusTotal = bonuses.reduce((a, b) => a + b.total, 0);

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Маркетинговые затраты</h1>
          <p className="muted" style={{ margin: 0 }}>Суммы, которые потрачены или будут потрачены на развитие контрагента. На дашборде они вычитаются из маржи: выручка − себестоимость − маркетинг = прибыль, и сравниваются с приростом продаж.</p>
        </div>
      </div>
      <Flash ok={sp.ok} error={sp.err} />

      {bonuses.length > 0 && (
        <section className="card flush">
          <h2>Бонусы сетей по договорам за {year} год: {kzt(bonusTotal)}</h2>
          <p className="small muted" style={{ padding: '0 20px', margin: '4px 0 12px' }}>
            Ретро, логистический и акционный бонусы из условий договоров: процент × база за год. Sell-in — продажи фабрики клиенту (история продаж и отчёт 1С),
            sell-out — загруженные продажи с полок. Бонусы заложены в цену канала; здесь — сколько начислено по факту.
          </p>
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Контрагент</th><th>Бонус</th><th className="num">База</th><th className="num">Начислено</th></tr></thead>
            <tbody>
              {bonuses.flatMap((b) => b.lines.map((l, i) => (
                <tr key={`${b.number}-${i}`}>
                  <td>{i === 0 ? <><a href={`/manager/sales/client/${b.counterparty_id}/documents`}>{b.counterparty}</a><div className="small muted">договор {b.number}</div></> : null}</td>
                  <td>{bonusLabel(l)} {num(l.pct)}%<div className="small muted">{BONUS_BASE[l.base]}</div></td>
                  <td className="num">{l.baseAmount ? kzt(l.baseAmount) : <span className="muted">нет данных</span>}</td>
                  <td className="num">{kzt(l.accrued)}</td>
                </tr>
              )))}
            </tbody>
          </table></div>
        </section>
      )}

      <section className="card">
        <h2>Добавить затраты</h2>
        <form action={createExpense} className="form-grid">
          <input type="hidden" name="back" value={back} />
          <label className="field">Контрагент
            <select name="counterparty_id" required defaultValue={cpFilter ?? ''}>
              <option value="" disabled>Выберите…</option>
              {counterparties.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label className="field">На что
            <input name="title" required maxLength={200} placeholder="Например, ретро-бонус 3% за выполнение плана" />
          </label>
          <label className="field">Вид
            <select name="kind" required defaultValue="bonus">
              {Object.entries(EXPENSE_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label className="field">Сумма, ₸
            <input name="amount_kzt" required inputMode="decimal" placeholder="1 500 000" />
          </label>
          <label className="field">Период с
            <input type="date" name="period_from" required defaultValue={today.slice(0, 8) + '01'} />
          </label>
          <label className="field">по
            <input type="date" name="period_to" required defaultValue={today} />
          </label>
          <label className="field">Статус
            <select name="status" defaultValue="plan">
              <option value="plan">План — будет потрачено</option>
              <option value="fact">Факт — потрачено</option>
            </select>
          </label>
          <label className="field">Комментарий
            <input name="comment" maxLength={1000} />
          </label>
          <div><button className="btn primary">Добавить</button></div>
        </form>
        <p className="small muted" style={{ marginBottom: 0 }}>Сумма распределяется по дням периода: затраты на квартал попадут в каждый месяц квартала поровну. Скидки по соглашениям сюда не вносите — они уже уменьшили цену и выручку.</p>
      </section>

      <section className="card flush">
        <div className="row" style={{ justifyContent: 'space-between', padding: '14px 18px 0', flexWrap: 'wrap', gap: 10 }}>
          <h2 style={{ margin: 0 }}>Журнал за {year} год</h2>
          <form className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <select name="y" defaultValue={String(year)}>
              {[year + 1, year, year - 1, year - 2].map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
            <select name="cp" defaultValue={cpFilter ?? ''}>
              <option value="">Все контрагенты</option>
              {counterparties.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <button className="btn small">Показать</button>
          </form>
        </div>
        {rows.length === 0 ? <Empty>Затрат за этот год нет.</Empty> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Контрагент / на что</th><th className="hide-sm">Вид</th><th>Период</th><th className="num">Сумма</th><th>Статус</th><th></th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td><strong>{r.counterparty}</strong><div className="small">{r.title}</div>{r.comment && <div className="small muted">{r.comment}</div>}</td>
                  <td className="hide-sm small">{EXPENSE_KINDS[r.kind] ?? r.kind}</td>
                  <td className="small">{fmtDate(r.period_from)} — {fmtDate(r.period_to)}</td>
                  <td className="num">{num(Number(r.amount_kzt))} ₸</td>
                  <td>
                    <form action={changeExpenseStatus} className="row" style={{ gap: 6 }}>
                      <input type="hidden" name="id" value={r.id} />
                      <input type="hidden" name="back" value={back} />
                      <input type="hidden" name="status" value={r.status === 'plan' ? 'fact' : 'plan'} />
                      <span className={`badge ${r.status === 'fact' ? 'ok' : 'info'}`}>{r.status === 'fact' ? 'факт' : 'план'}</span>
                      <button className="btn link small" title={r.status === 'plan' ? 'Отметить как потраченные' : 'Вернуть в план'}>
                        {r.status === 'plan' ? '→ факт' : '→ план'}
                      </button>
                    </form>
                  </td>
                  <td className="num">
                    <form action={deleteExpense}>
                      <input type="hidden" name="id" value={r.id} />
                      <input type="hidden" name="back" value={back} />
                      <ConfirmButton className="btn small danger" tone="danger" title="Удалить запись?" message={`${r.counterparty}: ${r.title}, ${num(Number(r.amount_kzt))} ₸`} confirmLabel="Удалить">Удалить</ConfirmButton>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr><td colSpan={3}>Итого: факт {kzt(totals.fact)}, план {kzt(totals.plan)}</td><td className="num">{num(totals.fact + totals.plan)} ₸</td><td colSpan={2}></td></tr></tfoot>
          </table></div>
        )}
      </section>
    </div>
  );
}
