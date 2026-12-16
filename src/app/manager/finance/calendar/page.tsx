import Link from 'next/link';
import { paymentRemind } from '@/app/actions/modules';
import { Empty, Flash } from '@/components/ui';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtDate, fmtDateTime, fmtMoney } from '@/lib/money';
import { BEFORE_DAYS, DUE_LABEL, DUE_TONE, paymentSchedule, type DueItem } from '@/lib/portal/reminders';

const KIND_LABEL: Record<string, string> = { before: 'за 3 дня', due: 'в день оплаты', overdue: 'о просрочке' };

/**
 * Финансы → Платёжный календарь: когда клиенты должны оплатить отгрузки, и напоминание клиенту одним нажатием.
 * Разбивка долга по отгрузкам — расчётная (1С присылает только сальдо по договору).
 */
export default async function PaymentCalendarPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireManager();
  const { items, migrated } = await paymentSchedule(db(), user.tenant_id);
  const horizon = sp.all === '1' ? items : items.filter((i) => i.days <= 14);
  const byCp = new Map<string, DueItem[]>();
  for (const i of horizon) byCp.set(i.counterparty_id, [...(byCp.get(i.counterparty_id) ?? []), i]);
  const groups = [...byCp.values()].sort((a, b) => a[0].due_date.localeCompare(b[0].due_date));
  const sumBy = (st: DueItem['status']) => {
    const m = new Map<string, bigint>();
    for (const i of items.filter((x) => x.status === st)) m.set(i.currency, (m.get(i.currency) ?? 0n) + i.open);
    return [...m].map(([c, v]) => fmtMoney(v, c)).join(' · ') || '—';
  };
  const auto = process.env.PAYMENT_REMINDERS_AUTO === '1';
  const back = `/manager/finance/calendar${sp.all === '1' ? '?all=1' : ''}`;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Платёжный календарь</h1>
          <p className="muted" style={{ margin: 0 }}>
            Срок оплаты отгрузки = дата отгрузки + отсрочка по договору. Открытой считается часть долга из 1С по последним отгрузкам
            (оплаты гасят самые старые). Это расчёт портала: точную разбивку ведёт 1С.
          </p>
        </div>
        <div className="row">
          <Link className="btn small" href="/manager/finance">← Финансы</Link>
          <Link className={`btn small ${sp.all === '1' ? '' : 'primary'}`} href="/manager/finance/calendar">14 дней</Link>
          <Link className={`btn small ${sp.all === '1' ? 'primary' : ''}`} href="/manager/finance/calendar?all=1">Все</Link>
        </div>
      </div>
      <Flash ok={sp.ok} error={sp.err} />
      {!migrated && <div className="alert warn">Чтобы отправлять напоминания, выполните миграцию <b>db/migrations/0018_prototype_modules.sql</b> в Supabase SQL Editor. Календарь уже работает.</div>}

      <div className="tiles">
        <div className="tile"><div className="label">Просрочено</div><div className="value small">{sumBy('overdue')}</div><div className="hint">по расчёту портала</div></div>
        <div className="tile"><div className="label">Сегодня</div><div className="value small">{sumBy('due')}</div></div>
        <div className="tile"><div className="label">Ближайшие {BEFORE_DAYS} дня</div><div className="value small">{sumBy('before')}</div></div>
        <div className="tile">
          <div className="label">Автонапоминания</div>
          <div className="value small">{auto ? 'включены' : 'выключены'}</div>
          <div className="hint">{auto ? 'каждое утро: за 3 дня, в день оплаты и при просрочке' : 'сейчас только вручную, кнопкой «Напомнить»'}</div>
        </div>
      </div>

      <section className="card flush">
        <h2>Кто и когда должен оплатить</h2>
        {groups.length ? (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Клиент / отгрузка</th><th>Договор</th><th>Оплатить до</th><th className="num">Открыто</th><th>Статус</th><th>Напоминания</th></tr></thead>
              <tbody>
                {groups.map((g) => {
                  const actionable = g.some((i) => i.status !== 'later');
                  return [
                    <tr key={g[0].counterparty_id} style={{ background: 'var(--surface-2, rgba(0,0,0,.03))' }}>
                      <td colSpan={5}><Link href={`/manager/sales/client/${g[0].counterparty_id}`}><b>{g[0].counterparty}</b></Link></td>
                      <td>
                        {migrated && actionable && (
                          <form action={paymentRemind}>
                            <input type="hidden" name="counterparty_id" value={g[0].counterparty_id} />
                            <input type="hidden" name="back" value={back} />
                            <button className="btn small">Напомнить</button>
                          </form>
                        )}
                      </td>
                    </tr>,
                    ...g.map((i) => (
                      <tr key={i.document_id}>
                        <td style={{ paddingLeft: 28 }}>Отгрузка {i.number ?? ''} от {fmtDate(i.doc_date)}</td>
                        <td className="small">{i.contract}</td>
                        <td>{fmtDate(i.due_date)}<div className="small muted">{i.days < 0 ? `${-i.days} дн. назад` : i.days === 0 ? 'сегодня' : `через ${i.days} дн.`}</div></td>
                        <td className="num">{fmtMoney(i.open, i.currency)}{i.open < i.amount && <div className="small muted">из {fmtMoney(i.amount, i.currency)}</div>}</td>
                        <td><span className={`badge ${DUE_TONE[i.status]}`}>{DUE_LABEL[i.status]}</span></td>
                        <td className="small muted">{i.reminded.map((r) => `${KIND_LABEL[r.kind] ?? r.kind}: ${fmtDateTime(r.sent_at)}`).join('; ') || '—'}</td>
                      </tr>
                    )),
                  ];
                })}
              </tbody>
            </table>
          </div>
        ) : <Empty>Оплат со сроком в ближайшие 14 дней нет.</Empty>}
      </section>
      <p className="small muted">
        Письмо уходит владельцу и бухгалтеру клиента (если их нет — всем сотрудникам клиента с почтой в портале) с перечнем отгрузок к оплате и суммой.
        Автоматическая отправка включается переменной окружения PAYMENT_REMINDERS_AUTO=1 на Vercel.
      </p>
    </div>
  );
}
