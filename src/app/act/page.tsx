import { notFound, redirect } from 'next/navigation';
import { PrintButton } from '@/components/PrintButton';
import { currentUser } from '@/lib/auth';
import { db } from '@/lib/db';
import { centsToString, fmtDate, fmtMoney, todayKz, toCents } from '@/lib/money';

export const metadata = { title: 'Акт сверки — КФ «Сауле»' };

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Акт сверки взаиморасчётов по договору за период — по данным 1С на портале.
 * Начальное и конечное сальдо считаются от последнего снимка сальдо 1С назад по реализациям и оплатам.
 * Предварительный: официальный акт с подписями формирует бухгалтерия в 1С.
 */
export default async function ActPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await currentUser();
  if (!user) redirect('/login');
  const sql = db();
  const today = todayKz();
  const to = sp.to && DATE.test(sp.to) ? sp.to : today;
  const from = sp.from && DATE.test(sp.from) ? sp.from : `${to.slice(0, 4)}-01-01`;
  const contracts = await sql`
    select c.id, c.number, c.contract_date, c.currency, c.counterparty_id, cp.name as cp_name
    from contracts c join counterparties cp on cp.id = c.counterparty_id
    where c.tenant_id = ${user.tenant_id}
      ${user.role === 'client' ? sql`and c.counterparty_id = ${user.counterparty_id}` : sql``}
      ${sp.cp && /^[0-9a-f-]{36}$/i.test(sp.cp) ? sql`and c.counterparty_id = ${sp.cp}` : sql``}
    order by cp.name, c.number`;
  if (contracts.length === 0) notFound();
  const c = contracts.find((x) => x.id === sp.contract) ?? contracts[0];
  const [bal] = await sql`select * from balances where contract_id = ${c.id}`;
  const [buyer] = await sql`select legal_name, bin from counterparty_profiles where counterparty_id = ${c.counterparty_id}`;
  const [tenant] = await sql`select name from tenants where id = ${user.tenant_id}`;
  const docs = await sql`
    select doc_date as d, number, amount from documents
    where tenant_id = ${user.tenant_id} and contract_id = ${c.id} and kind = 'shipment' and deleted = false and doc_date is not null`;
  const pays = await sql`
    select pay_date as d, guid_1c, amount, purpose from payments
    where tenant_id = ${user.tenant_id} and contract_id = ${c.id} and deleted = false`;
  const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10);
  // Сальдо «нам должны» (+) / «мы должны» (аванс, −) на момент снимка 1С.
  const asOf = bal ? iso(bal.as_of) : today;
  const net = bal ? toCents(String(bal.debt)) - toCents(String(bal.advance)) : 0n;
  // Снимок — текущее сальдо. Сальдо на конец дня X = снимок − реализации после X + оплаты после X.
  const after = (x: string) => {
    let s = net;
    for (const r of docs) if (iso(r.d) > x) s -= toCents(String(r.amount ?? 0));
    for (const r of pays) if (iso(r.d) > x) s += toCents(String(r.amount));
    return s;
  };
  const prev = new Date(`${from}T00:00:00Z`); prev.setUTCDate(prev.getUTCDate() - 1);
  const opening = after(prev.toISOString().slice(0, 10));
  const closing = after(to);
  const rows = [
    ...docs.filter((r) => iso(r.d) >= from && iso(r.d) <= to).map((r) => ({ d: iso(r.d), text: `Реализация (З-2) № ${r.number ?? '—'}`, debit: toCents(String(r.amount ?? 0)), credit: 0n })),
    ...pays.filter((r) => iso(r.d) >= from && iso(r.d) <= to).map((r) => ({ d: iso(r.d), text: !r.purpose ? 'Оплата' : /^оплат/i.test(String(r.purpose)) ? String(r.purpose).slice(0, 100) : `Оплата · ${String(r.purpose).slice(0, 80)}`, debit: 0n, credit: toCents(String(r.amount)) })),
  ].sort((a, b) => a.d.localeCompare(b.d) || Number(b.debit - a.debit));
  const sumD = rows.reduce((s, r) => s + r.debit, 0n);
  const sumC = rows.reduce((s, r) => s + r.credit, 0n);
  const m = (v: bigint) => (v === 0n ? '' : fmtMoney(centsToString(v < 0n ? -v : v)));
  const side = (v: bigint) => (v > 0n ? { d: m(v), c: '' } : { d: '', c: m(v) });
  const op = side(opening), cl = side(closing);
  const buyerName = buyer?.legal_name ?? c.cp_name;
  const back = user.role === 'client' ? '/finance' : '/manager/finance';

  return (
    <div className="spec">
      <form className="no-print" style={{ flexWrap: 'wrap', alignItems: 'end' }}>
        <PrintButton />
        <a className="btn" href={back}>← Финансы</a>
        {sp.cp && <input type="hidden" name="cp" value={sp.cp} />}
        <label className="field">Договор
          <select name="contract" defaultValue={c.id}>
            {contracts.map((x) => <option key={x.id} value={x.id}>{user.role === 'client' ? '' : `${x.cp_name} · `}{x.number} ({x.currency})</option>)}
          </select>
        </label>
        <label className="field">С<input type="date" name="from" defaultValue={from} /></label>
        <label className="field">По<input type="date" name="to" defaultValue={to} max={today} /></label>
        <button className="btn">Показать</button>
      </form>

      <h1>Акт сверки взаимных расчётов</h1>
      <div>за период с {fmtDate(from)} по {fmtDate(to)} · договор № {c.number}{c.contract_date && ` от ${fmtDate(c.contract_date)}`} · валюта {c.currency}</div>
      <div style={{ marginTop: 6 }}>между {tenant?.name ?? 'КФ «Сауле»'} и {buyerName}{buyer?.bin && ` (БИН ${buyer.bin})`}</div>

      <table>
        <thead>
          <tr><th rowSpan={2} style={{ width: 90 }}>Дата</th><th rowSpan={2}>Документ</th><th colSpan={2}>По данным {tenant?.name ?? 'поставщика'}</th></tr>
          <tr><th className="num">Дебет</th><th className="num">Кредит</th></tr>
        </thead>
        <tbody>
          <tr><td /><th style={{ textAlign: 'left' }}>Сальдо на {fmtDate(from)}</th><td className="num">{op.d}</td><td className="num">{op.c}</td></tr>
          {rows.length === 0 && <tr><td colSpan={4} style={{ textAlign: 'center', color: '#666' }}>Движений за период нет</td></tr>}
          {rows.map((r, i) => (
            <tr key={i}><td>{fmtDate(r.d)}</td><td>{r.text}</td><td className="num">{m(r.debit)}</td><td className="num">{m(r.credit)}</td></tr>
          ))}
          <tr><td /><th style={{ textAlign: 'left' }}>Обороты за период</th><td className="num">{m(sumD)}</td><td className="num">{m(sumC)}</td></tr>
          <tr><td /><th style={{ textAlign: 'left' }}>Сальдо на {fmtDate(to)}</th><td className="num"><strong>{cl.d}</strong></td><td className="num"><strong>{cl.c}</strong></td></tr>
        </tbody>
      </table>

      <p style={{ marginTop: 12 }}>
        {closing > 0n ? <>На {fmtDate(to)} задолженность {buyerName} перед {tenant?.name ?? 'поставщиком'}: <strong>{fmtMoney(centsToString(closing), c.currency)}</strong>.</>
          : closing < 0n ? <>На {fmtDate(to)} задолженность {tenant?.name ?? 'поставщика'} перед {buyerName} (аванс): <strong>{fmtMoney(centsToString(-closing), c.currency)}</strong>.</>
          : <>На {fmtDate(to)} задолженность отсутствует.</>}
      </p>
      <p style={{ color: '#666', fontSize: 12 }}>
        Предварительный акт по данным 1С на портале (сальдо 1С на {fmtDate(asOf)}{bal ? '' : ' — не получено, начальное сальдо считается нулевым'}).
        Официальный акт с подписями формирует бухгалтерия. Корректировки и возвраты, не переданные из 1С, в акте не отражены.
      </p>
      <div className="parties" style={{ marginTop: 32 }}>
        <div>От поставщика: ____________________ / ____________</div>
        <div>От покупателя: ____________________ / ____________</div>
      </div>
    </div>
  );
}
