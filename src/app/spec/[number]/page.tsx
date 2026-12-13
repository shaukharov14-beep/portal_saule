import { notFound, redirect } from 'next/navigation';
import { PrintButton } from '@/components/PrintButton';
import { currentUser } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtDate, fmtMoney, fmtQty } from '@/lib/money';
import { totalsOf, unitWeight, unitsPer } from '@/lib/portal/packaging';
import { loadOrder } from '@/lib/portal/queries';

export const metadata = { title: 'Спецификация заказа — КФ «Сауле»' };

const r = (n: number, d: number) => n.toLocaleString('ru-RU', { maximumFractionDigits: d });

/**
 * «Спецификация заказа»: полная информация о заказе для печати или сохранения в PDF из браузера.
 * Фирменный шаблон спецификации (этап 4) заменит эту форму, когда придут шаблоны Word/Excel.
 */
export default async function SpecPage({ params }: { params: Promise<{ number: string }> }) {
  const { number } = await params;
  const user = await currentUser();
  if (!user) redirect('/login');
  const sql = db();
  const data = await loadOrder(sql, user.tenant_id, decodeURIComponent(number), user.role === 'client' ? user.counterparty_id! : undefined);
  if (!data) notFound();
  const { order: o, lines } = data;
  const [buyer] = await sql`select * from counterparty_profiles where counterparty_id = ${o.counterparty_id}`;
  const [contract] = await sql`select number, contract_date, incoterms, delivery_point, payment_delay_days from contracts where id = ${o.contract_id}`;
  const [tenant] = await sql`select name from tenants where id = ${user.tenant_id}`;
  const t = totalsOf(lines.map((l) => ({ qty: String(l.qty), pack: l as never })));
  const cur = o.currency;

  return (
    <div className="spec">
      <div className="no-print">
        <PrintButton />
        <a className="btn" href={user.role === 'client' ? `/orders/${encodeURIComponent(o.number)}` : `/manager/orders/${encodeURIComponent(o.number)}`}>← К заказу</a>
      </div>
      <h1>Спецификация заказа № {o.number}</h1>
      <div>от {fmtDate(o.order_date)} · к договору № {contract.number}{contract.contract_date && ` от ${fmtDate(contract.contract_date)}`}</div>

      <div className="parties">
        <div>
          <strong>Поставщик</strong>
          <div>{tenant?.name ?? 'КФ «Сауле»'}</div>
        </div>
        <div>
          <strong>Покупатель</strong>
          <div>{buyer?.legal_name ?? o.counterparty_name}</div>
          {buyer?.bin && <div>БИН/ИИН: {buyer.bin}</div>}
          {buyer?.legal_address && <div>Адрес: {buyer.legal_address}</div>}
          {buyer?.actual_address && <div>Склад: {buyer.actual_address}</div>}
          {buyer?.bank_name && <div>{buyer.bank_name}{buyer.bank_bik && `, БИК ${buyer.bank_bik}`}{buyer.bank_account && `, ИИК ${buyer.bank_account}`}</div>}
        </div>
      </div>

      <table>
        <tbody>
          <tr><th style={{ width: '30%' }}>Статус</th><td>{o.status === 'submitted' || o.status === 'needs_approval' ? 'ожидает подтверждения менеджером' : 'подтверждён'}</td></tr>
          <tr><th>Дата готовности</th><td>{o.ready_date ? fmtDate(o.ready_date) : 'будет указана при подтверждении'}</td></tr>
          <tr><th>Получение</th><td>{o.delivery_method === 'pickup' ? 'самовывоз со склада поставщика' : 'доставка'}{contract.incoterms && ` · ${contract.incoterms}`}{contract.delivery_point && ` · ${contract.delivery_point}`}</td></tr>
          <tr><th>Оплата</th><td>{Number(contract.payment_delay_days) === 0 ? 'предоплата' : `отсрочка ${contract.payment_delay_days} дн. от даты отгрузки`}</td></tr>
          {o.invoice_number && <tr><th>Счёт на оплату</th><td>№ {o.invoice_number} от {fmtDate(o.invoice_date)}</td></tr>}
        </tbody>
      </table>

      <table>
        <thead>
          <tr>
            <th>№</th><th>Артикул</th><th>Наименование</th><th>Ед.</th><th className="num">Кол-во</th><th className="num">Коробок</th>
            <th className="num">Вес, кг</th><th className="num">Объём, м³</th><th className="num">Цена, {cur}</th><th className="num">Скидка</th><th className="num">Сумма, {cur}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => {
            const q = Number(l.qty);
            const box = unitsPer(l as never, 'box');
            const w = unitWeight(l as never);
            const vol = box && l.box_volume_m3 ? (q / box) * Number(l.box_volume_m3) : null;
            return (
              <tr key={l.id}>
                <td>{l.line_no}</td>
                <td>{l.sku ?? ''}</td>
                <td>{l.name}{l.agreement_number && <div style={{ fontSize: 11 }}>соглашение {l.agreement_number}</div>}</td>
                <td>{l.unit}</td>
                <td className="num">{fmtQty(String(l.qty))}</td>
                <td className="num">{box ? r(q / box, 2) : '—'}</td>
                <td className="num">{w !== null ? r(q * w, 2) : '—'}</td>
                <td className="num">{vol !== null ? r(vol, 3) : '—'}</td>
                <td className="num">{fmtMoney(String(l.price))}</td>
                <td className="num">{Number(l.discount_pct) > 0 ? `${fmtQty(String(l.discount_pct))}%` : '—'}</td>
                <td className="num">{fmtMoney(String(l.amount))}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr>
            <th colSpan={5} style={{ textAlign: 'left' }}>Итого</th>
            <th className="num">{t.boxes > 0 ? r(t.boxes, 1) : '—'}</th>
            <th className="num">{r(t.kg, 1)}</th>
            <th className="num">{t.m3 > 0 ? r(t.m3, 2) : '—'}</th>
            <th></th><th></th>
            <th className="num">{fmtMoney(String(o.total), cur)}</th>
          </tr>
        </tfoot>
      </table>
      {t.pallets > 0 && t.noPallet === 0 && <p>Паллет: ≈ {r(t.pallets, 2)}</p>}
      {o.comment && <p><strong>Комментарий покупателя:</strong> {o.comment}</p>}

      <div className="parties" style={{ marginTop: 32 }}>
        <div>Поставщик: ____________________</div>
        <div>Покупатель: ____________________</div>
      </div>
    </div>
  );
}
