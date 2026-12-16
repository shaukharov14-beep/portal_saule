import { notFound } from 'next/navigation';
import { PrintButton } from '@/components/PrintButton';
import { requireUser } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtDate, fmtMoney, fmtQty } from '@/lib/money';
import { clientDocKinds, DOC_KINDS, loadShipDocs, parseKinds, type DocKind, type ShipDocs } from '@/lib/portal/shipdocs';
import { amountInWords, currencyWord, CURRENCY_TITLE } from '@/lib/words';

export const metadata = { title: 'Отгрузочные документы — КФ «Сауле»' };

const fx = (v: number | null, d: number) => (v === null ? '—' : v.toLocaleString('ru-RU', { minimumFractionDigits: d, maximumFractionDigits: d }));
const lines = (t: string) => t.split('\n').filter((s) => s.trim());

/**
 * Отгрузочные документы заказа: по одному или комплектом, в порядке Диаса —
 * 1 инвойс, 2 упаковочный лист, 3 спецификация, 4 CMR, 5 ТТН. Каждый документ — с новой страницы, ТТН — альбомом.
 */
export default async function ShipDocsPage({ params, searchParams }: {
  params: Promise<{ number: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ number }, sp] = await Promise.all([params, searchParams]);
  const user = await requireUser();
  const s = await loadShipDocs(db(), user.tenant_id, decodeURIComponent(number));
  if (!s) notFound();
  const isClient = user.role === 'client';
  // Клиент — только свои заказы и только с подтверждения менеджером.
  if (isClient && s.order.counterparty_id !== user.counterparty_id) notFound();
  const allowed = isClient ? clientDocKinds(s) : DOC_KINDS.map((k) => k.key);
  if (allowed.length === 0) notFound();
  const kinds = parseKinds(sp.d).filter((k) => allowed.includes(k));
  const back = `${isClient ? '/orders' : '/manager/orders'}/${encodeURIComponent(s.order.number)}`;
  const render: Record<DocKind, () => React.ReactNode> = {
    invoice: () => <Invoice s={s} />,
    packing: () => <Packing s={s} />,
    spec: () => <Spec s={s} />,
    cmr: () => <Cmr s={s} />,
    ttn: () => <Ttn s={s} />,
  };

  return (
    <div className="spec shipdocs">
      <div className="no-print" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
        <PrintButton />
        <a className="btn" href={back}>← К заказу {s.order.number}</a>
        <form method="get" className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          {DOC_KINDS.map((k, i) => allowed.includes(k.key) && (
            <label key={k.key} className="row small" style={{ gap: 4 }}>
              <input type="checkbox" name="d" value={k.key} defaultChecked={kinds.includes(k.key)} /> {i + 1}. {k.label}
            </label>
          ))}
          <button className="btn small">Показать</button>
        </form>
      </div>
      {kinds.length === 0 && <p className="no-print">Отметьте хотя бы один документ.</p>}
      {kinds.map((k) => (
        <section key={k} className={`sd ${k === 'ttn' ? 'sd-land' : ''}`}>{render[k]()}</section>
      ))}
    </div>
  );
}

function Sign({ s }: { s: ShipDocs }) {
  return (
    <p className="sd-sign"><strong>{s.factory.director_position} {s.factory.legal_name} ______________ {s.factory.director}</strong></p>
  );
}

function Head({ s, title, numLabel }: { s: ShipDocs; title: string; numLabel: string }) {
  const { d, order, contract, buyer } = s;
  return (
    <>
      <h1 className="sd-title">{title}</h1>
      <div className="sd-head">
        <div>{numLabel}: <u>&nbsp;{d.doc_number}&nbsp;</u></div>
        <div>Контракт № {contract?.number ?? order.contract_number}{contract?.contract_date && ` от ${fmtDate(contract.contract_date)}`}</div>
        <div>Номер машины: {d.vehicle_plate || '_________'}</div>
        <div>Номер прицепа: {d.trailer_plate || '_________'}</div>
        <div>Дата: {fmtDate(d.doc_date)} г.</div>
        <div>Покупатель: <strong>{s.buyerName}</strong></div>
        {buyer?.legal_address && <div>Адрес: {buyer.legal_address}</div>}
        <div>Поставщик: <strong>{s.factory.legal_name}</strong>, БИН <u>{s.factory.bin}</u></div>
        <div>Адрес: {s.factory.address}</div>
        <div>От: {d.route_from || '—'}</div>
        <div>До: {d.route_to || '—'}</div>
        {title === 'ИНВОЙС' && <div>Условия поставки: {d.incoterms || '—'}</div>}
        <div>Страна происхождения: {d.origin}</div>
      </div>
    </>
  );
}

function Invoice({ s }: { s: ShipDocs }) {
  const cur = s.order.currency;
  return (
    <>
      <Head s={s} title="ИНВОЙС" numLabel="Номер инвойса" />
      <table>
        <thead><tr><th>№</th><th>Наименование</th><th className="num">Кол-во</th><th>Ед.</th><th className="num">Цена</th><th className="num">Сумма</th></tr></thead>
        <tbody>
          {s.lines.map((l, i) => (
            <tr key={l.id}><td>{i + 1}</td><td>{l.name}</td><td className="num">{fmtQty(l.qty)}</td><td>{l.unit}</td>
              <td className="num">{fmtMoney(l.price)}</td><td className="num">{fmtMoney(l.amount)}</td></tr>
          ))}
        </tbody>
      </table>
      <p>Всего наименований: {s.lines.length}</p>
      <p>Всего к оплате: <strong>{fmtMoney(s.totals.amount)} {currencyWord(s.totals.amount, cur)}</strong>. В том числе НДС: <strong>{fmtMoney(s.totals.vat)}</strong></p>
      <p className="small">{amountInWords(s.totals.amount, cur)}</p>
      <Sign s={s} />
    </>
  );
}

function Packing({ s }: { s: ShipDocs }) {
  const t = s.totals;
  return (
    <>
      <Head s={s} title="УПАКОВОЧНЫЙ ЛИСТ" numLabel="Номер упаковочного листа" />
      <table>
        <thead><tr>
          <th>№</th><th>Наименование</th><th>Ед. изм.</th><th className="num">Кол-во</th><th className="num">Кол-во мест / гофрокоробок</th>
          <th className="num">Вес нетто (кг)</th><th className="num">Вес брутто (кг)</th><th className="num">Объём (м³)</th>
        </tr></thead>
        <tbody>
          {s.lines.map((l, i) => (
            <tr key={l.id}><td>{i + 1}</td><td>{l.name}</td><td>{l.unit}</td><td className="num">{fmtQty(l.qty)}</td>
              <td className="num">{l.places === null ? '—' : fmtQty(l.places)}</td><td className="num">{fx(l.net, 1)}</td>
              <td className="num">{fx(l.gross, 1)}</td><td className="num">{fx(l.volume, 2)}</td></tr>
          ))}
        </tbody>
        <tfoot><tr>
          <th colSpan={4} style={{ textAlign: 'left' }}>Итого:</th>
          <th className="num">{fmtQty(t.places)}</th><th className="num">{fx(t.net, 1)}</th><th className="num">{fx(t.gross, 1)}</th><th className="num">{fx(t.volume, 2)}</th>
        </tr></tfoot>
      </table>
      <Sign s={s} />
    </>
  );
}

function Spec({ s }: { s: ShipDocs }) {
  const { d, contract, order, buyer, factory: f } = s;
  const cur = order.currency;
  const cn = contract?.number ?? order.contract_number;
  const units = [...new Set(s.lines.map((l) => l.unit))];
  const unitName = units.map((u) => (/^кг$/i.test(u) ? 'Килограмм' : /^шт/i.test(u) ? 'штука' : u)).join(' / ');
  const qtyByUnit = units.map((u) => `${fmtQty(s.lines.filter((l) => l.unit === u).reduce((x, l) => x + Number(l.qty), 0))} ${u}`).join('; ');
  const docs = ['Счёт-фактура, инвойс, содержащий номер и дату контракта, условия поставки;', 'Международная транспортная накладная CMR;', 'Декларация о соответствии, сертификат качества;', 'Экспортная декларация'];
  const buyerReq = [
    buyer?.legal_address, buyer?.bin && `ИНН/БИН ${buyer.bin}`, buyer?.bank_account && `р/с ${buyer.bank_account}`,
    buyer?.bank_name && `в ${buyer.bank_name}`, buyer?.bank_bik && `БИК/SWIFT ${buyer.bank_bik}`, buyer?.kbe && `КБе ${buyer.kbe}`,
    buyer?.company_email && `e-mail: ${buyer.company_email}`,
  ].filter(Boolean) as string[];
  let i = 0;
  const no = () => `${++i}.`;
  return (
    <>
      <p className="sd-right"><em>Приложение № 1</em></p>
      <p className="sd-center"><strong><em>Спецификация № {d.doc_number}</em></strong><br />
        <strong>к Договору поставки кондитерской продукции № {cn}</strong></p>
      <table className="sd-spec">
        <tbody>
          <tr><td colSpan={4}><strong>Спецификация № {d.doc_number}</strong><br />к Договору поставки кондитерской продукции <strong>№ {cn}</strong></td></tr>
          <tr><td colSpan={4}>Заключено {fmtDate(d.doc_date)} года</td></tr>
          <tr><td>{no()} Стороны:</td><td colSpan={3}><u>Продавец:</u> <strong>{f.legal_name}</strong><br /><u>Покупатель:</u> <strong>{s.buyerName}</strong></td></tr>
          <tr><td>{no()} Наименование товара:</td><td colSpan={3}>Продукция в ассортименте</td></tr>
          <tr><td>{no()} Код ТН ВЭД:</td><td colSpan={3}>{d.hs_code}</td></tr>
          <tr><td>{no()} Упаковка товара:</td><td colSpan={3}>{f.packaging}</td></tr>
          <tr><td>{no()} Единица измерения:</td><td colSpan={3}>{unitName}</td></tr>
          <tr><td>{no()} Количество:</td><td colSpan={3}>{qtyByUnit}</td></tr>
          <tr><td>{no()} Валюта платежа:</td><td colSpan={3}>{cur} ({CURRENCY_TITLE[cur] ?? cur})</td></tr>
          <tr><td colSpan={4}>{no()} Цена за единицу:</td></tr>
          <tr className="sd-sub"><th>Наименование</th><th className="num">Кол-во</th><th className="num">Цена, {cur}</th><th className="num">Сумма, {cur}</th></tr>
          {s.lines.map((l) => (
            <tr key={l.id}><td>{l.name}</td><td className="num">{fmtQty(l.qty)} {l.unit}</td><td className="num">{fmtMoney(l.price)}</td><td className="num">{fmtMoney(l.amount)}</td></tr>
          ))}
          <tr><td>{no()} Цена партии:</td><td colSpan={3}><strong>{fmtMoney(s.totals.amount)} {cur}</strong>{Number(s.totals.vat) > 0 && `, в т. ч. НДС ${fmtMoney(s.totals.vat)}`}</td></tr>
          <tr><td>{no()} Условия поставки:</td><td colSpan={3}>{d.incoterms}</td></tr>
          <tr><td>{no()} Срок поставки:</td><td colSpan={3}>{d.delivery_term}</td></tr>
          <tr><td>{no()} Срок оплаты:</td><td colSpan={3}>{d.payment_terms}</td></tr>
          <tr><td>{no()} Иные условия:</td><td colSpan={3}>{d.other_terms}</td></tr>
          <tr><td>{no()} Сопроводительные документы:</td><td colSpan={3}>{docs.map((x) => <div key={x}>{x}</div>)}</td></tr>
          <tr>
            <td colSpan={2} className="sd-req">
              <strong>{no()} Платёжные реквизиты Продавца</strong>
              <div><strong>{f.legal_name}</strong></div>
              <div>{f.address}</div>
              {f.postcode && <div>почтовый индекс: {f.postcode}</div>}
              <div>БИН {f.bin}</div>
              {lines(s.factoryBank).map((x, k) => <div key={k}>{x}</div>)}
              {f.email && <div>e-mail: {f.email}</div>}
              <p><strong>{f.director_position} {f.director} ______________</strong></p>
            </td>
            <td colSpan={2} className="sd-req">
              <strong>{no()} Платёжные реквизиты Покупателя</strong>
              <div><strong>{s.buyerName}</strong></div>
              {buyerReq.map((x, k) => <div key={k}>{x}</div>)}
              <p><strong>{buyer?.director_position || 'Директор'} {buyer?.director_name ?? ''} ______________</strong></p>
            </td>
          </tr>
        </tbody>
      </table>
    </>
  );
}

/** Клетка CMR: номер графы, подпись по-русски и по-немецки, содержимое. */
function Box({ n, ru, de, children, className }: { n?: string | number; ru: string; de?: string; children?: React.ReactNode; className?: string }) {
  return (
    <div className={`cmr-box ${className ?? ''}`}>
      <div className="cmr-lbl">{n !== undefined && <b>{n}</b>} {ru}{de && <><br /><i>{de}</i></>}</div>
      <div className="cmr-val">{children}</div>
    </div>
  );
}

function Cmr({ s }: { s: ShipDocs }) {
  const { d, factory: f, buyer, totals: t } = s;
  return (
    <div className="cmr">
      <div className="cmr-grid">
        <Box n={1} ru="Отправитель (наименование, адрес, страна)" de="Absender (Name, Anschrift, Land)">
          <div>{f.legal_name}</div><div>{f.address}</div>
        </Box>
        <div className="cmr-box cmr-title">
          <div><strong>МЕЖДУНАРОДНАЯ ТОВАРНО-ТРАНСПОРТНАЯ НАКЛАДНАЯ</strong><br /><i>Internationaler Frachtbrief</i></div>
          <div className="cmr-no"><span className="cmr-logo">CMR</span> № {d.cmr_number || d.doc_number}</div>
          <div className="cmr-tiny">Данная перевозка, несмотря ни на какие прочие договоры, осуществляется в соответствии с условиями Конвенции о договоре международной дорожной перевозки грузов (КДПГ).</div>
        </div>
        <Box n={2} ru="Получатель (наименование, адрес, страна)" de="Empfänger (Name, Anschrift, Land)">
          <div>{s.buyerName}</div><div>{buyer?.legal_address}</div>
        </Box>
        <Box n={16} ru="Перевозчик (наименование, адрес, страна)" de="Frachtführer (Name, Anschrift, Land)">{d.carrier}</Box>
        <Box n={3} ru="Место разгрузки груза" de="Auslieferungsort des Gutes">
          <div>Место / Ort: {d.unload_place}</div><div>Страна / Land: {d.unload_country}</div>
        </Box>
        <Box n={17} ru="Последующий перевозчик (наименование, адрес, страна)" de="Nachfolgende Frachtführer" />
        <Box n={4} ru="Место и дата погрузки груза" de="Ort und Tag der Übernahme des Gutes">
          <div>Место / Ort: {f.loading_point}</div><div>Страна / Land: {f.origin}</div><div>Дата / Datum: {fmtDate(d.doc_date)}</div>
        </Box>
        <Box n={18} ru="Оговорки и замечания перевозчика" de="Vorbehalte und Bemerkungen der Frachtführer" />
        <Box n={5} ru="Прилагаемые документы" de="Beigefügte Dokumente" className="cmr-wide">
          {lines(d.attached).map((x, k) => <div key={k}>{x}</div>)}
        </Box>
      </div>
      <table className="cmr-goods">
        <thead><tr>
          <th>6 Знаки и номера<br /><i>Kennzeichen und Nummern</i></th><th>7 Количество мест<br /><i>Anzahl der Packstücke</i></th>
          <th>8 Род упаковки<br /><i>Art der Verpackung</i></th><th>9 Наименование груза<br /><i>Bezeichnung des Gutes</i></th>
          <th>10 Статист. №<br /><i>Statistik-Nr.</i></th><th>11 Вес брутто, кг<br /><i>Bruttogew., kg</i></th><th>12 Объём, м³<br /><i>Umfang in m³</i></th>
        </tr></thead>
        <tbody><tr>
          <td></td><td className="num">{t.places ? fmtQty(t.places) : '—'}</td><td>{d.pack_kind}</td>
          <td>{d.goods}{t.places ? `, ${fmtQty(t.places)} коробок` : ''}</td><td>{d.hs_code}</td>
          <td className="num">{fx(t.gross, 1)}</td><td className="num">{t.volume ? fx(t.volume, 2) : '—'}</td>
        </tr></tbody>
      </table>
      <div className="cmr-grid">
        <Box n={13} ru="Указания отправителя (таможенная и прочая обработка)" de="Anweisungen des Absenders">
          {d.seal && <div>Пломба № {d.seal}</div>}
        </Box>
        <Box n={19} ru="Подлежит оплате" de="Zu zahlen vom" />
        <Box n={14} ru="Возврат" de="Rückerstattung" />
        <Box n={20} ru="Особые согласованные условия" de="Besondere Vereinbarungen" />
        <Box n={15} ru="Условия оплаты" de="Frachtzahlungsanweisungen">{d.incoterms}</Box>
        <Box n={21} ru="Составлена в" de="Ausgefertigt in">{f.from_city.replace(/,.*$/, '')} · Дата / am: {fmtDate(d.doc_date)}</Box>
      </div>
      <div className="cmr-grid cmr-3">
        <Box n={22} ru="Подпись и штамп отправителя" de="Unterschrift und Stempel des Absenders"><div className="cmr-signspace" /></Box>
        <Box n={23} ru="Подпись и штамп перевозчика" de="Unterschrift und Stempel des Frachtführers">
          <div>Фамилии водителей: {d.driver}</div><div className="cmr-signspace" />
        </Box>
        <Box n={24} ru="Груз получен · Подпись и штамп получателя" de="Gut empfangen · Unterschrift und Stempel des Empfängers">
          <div>Дата «___» __________ 20__</div><div className="cmr-signspace" />
        </Box>
      </div>
      <div className="cmr-grid">
        <Box n={25} ru="Регистрационный номер" de="Amtl. Kennzeichen">
          <div>Тягач / Kfz: {d.vehicle_plate}</div><div>Полуприцеп / Anhänger: {d.trailer_plate}</div>
        </Box>
        <Box n={26} ru="Марка" de="Typ">
          <div>Тягач / Kfz: {d.vehicle_make}</div><div>Полуприцеп / Anhänger: {d.trailer_make}</div>
        </Box>
      </div>
    </div>
  );
}

function Ttn({ s }: { s: ShipDocs }) {
  const { d, factory: f, totals: t, order } = s;
  const vehicle = [d.vehicle_make, d.vehicle_plate].filter(Boolean).join(', ');
  const trailer = [d.trailer_make, d.trailer_plate].filter(Boolean).join(', ');
  return (
    <div className="ttn">
      <div className="ttn-top">
        <div className="small">1-й экз. — грузоотправителю<br />2-й экз. — грузополучателю<br />3-й и 4-й экз. — перевозчику</div>
        <div className="ttn-title"><strong>ТОВАРНО-ТРАНСПОРТНАЯ НАКЛАДНАЯ № {d.ttn_number || order.number}</strong><br />от {fmtDate(d.doc_date)}</div>
      </div>
      <table className="ttn-hdr"><tbody>
        <tr><th>Автомобиль</th><td>{vehicle}</td><th>к путевому листу</th><td>№ ____ серия ____</td></tr>
        <tr><th>Перевозчик</th><td>{d.carrier}</td><th>Водитель</th><td>{d.driver}</td></tr>
        <tr><th>Заказчик (плательщик)</th><td colSpan={3}>{d.payer}</td></tr>
        <tr><th>Грузоотправитель</th><td colSpan={3}>{f.legal_name}, БИН {f.bin}, {f.address}</td></tr>
        <tr><th>Грузополучатель</th><td colSpan={3}>{d.consignee}</td></tr>
        <tr><th>Пункт погрузки</th><td>{f.loading_point}</td><th>Пункт разгрузки</th><td>{d.unload_place}{d.unload_country && `, ${d.unload_country}`}</td></tr>
        <tr><th>Переадресовка</th><td></td><th>Прицеп</th><td>{trailer}</td></tr>
      </tbody></table>
      <div className="ttn-sec">СВЕДЕНИЯ О ГРУЗЕ</div>
      <table className="ttn-goods">
        <thead>
          <tr>
            <th>Номенкл. №, код</th><th>№ прейск., позиция</th><th>Наименование продукции, товара (груза)</th><th>Ед. изм.</th>
            <th className="num">Кол-во</th><th className="num">Цена</th><th className="num">Сумма</th><th>С грузом следуют документы</th>
            <th>Вид упаковки</th><th className="num">Кол-во мест</th><th>Способ опред. массы</th><th>Код груза</th><th>Класс груза</th><th className="num">Масса брутто, т</th>
          </tr>
          <tr className="ttn-colno">{Array.from({ length: 14 }, (_, k) => <th key={k}>{k + 1}</th>)}</tr>
        </thead>
        <tbody>
          {s.lines.map((l, k) => (
            <tr key={l.id}>
              <td>{l.sku}</td><td></td><td>{l.name}</td><td>{l.unit}</td><td className="num">{fx(Number(l.qty), 3)}</td>
              <td className="num">{fmtMoney(l.price)}</td><td className="num">{fmtMoney(l.amount)}</td>
              <td>{k === 0 ? `Инвойс №${d.doc_number}, спецификация №${d.doc_number}` : ''}</td><td>{d.pack_kind}</td>
              <td className="num">{l.places ?? ''}</td><td></td><td>{d.hs_code}</td><td></td>
              <td className="num">{l.gross === null ? '' : fx(l.gross / 1000, 3)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr>
          <th colSpan={4} style={{ textAlign: 'right' }}>Итого</th><th className="num">{fx(t.qty, 3)}</th><th></th>
          <th className="num">{fmtMoney(t.amount)}</th><th></th><th></th><th className="num">{t.places ? fmtQty(t.places) : ''}</th>
          <th colSpan={3}></th><th className="num">{fx(t.gross / 1000, 3)}</th>
        </tr></tfoot>
      </table>
      <p>Всего отпущено на сумму: <strong>{amountInWords(t.amount, order.currency)}</strong>{Number(t.vat) > 0 && <>, в т. ч. НДС {fmtMoney(t.vat)}</>}</p>
      <div className="ttn-signs">
        <div>Отпуск разрешил: {f.release_by || '__________________'} ___________<br /><span className="small">должность, подпись</span></div>
        <div>Указанный груз с исправной пломбой, тарой и упаковкой<br />Кол. мест: {t.places ? fmtQty(t.places) : '____'} · Массой брутто, т: {fx(t.gross / 1000, 3)}</div>
        <div>По доверенности № ______ от ______<br />выданной ______________________</div>
        <div>Сдал: ______________________<br /><span className="small">должность, Ф.И.О., подпись, штамп</span></div>
        <div>Принял водитель-экспедитор: {d.driver || '______________'} ________<br /><span className="small">Ф.И.О., подпись</span></div>
        <div>Груз получил: ______________________<br /><span className="small">должность, Ф.И.О., подпись грузополучателя</span></div>
      </div>
      <div className="ttn-sec">ПОГРУЗОЧНО-РАЗГРУЗОЧНЫЕ ОПЕРАЦИИ</div>
      <table className="ttn-ops"><thead><tr>
        <th>Операция</th><th>Исполнитель</th><th>Способ</th><th>Код</th><th>Прибытие</th><th>Убытие</th><th>Простой</th><th>Доп. операции</th><th>Подпись</th>
      </tr></thead><tbody>
        <tr><td>Погрузка</td>{Array.from({ length: 8 }, (_, k) => <td key={k}></td>)}</tr>
        <tr><td>Разгрузка</td>{Array.from({ length: 8 }, (_, k) => <td key={k}></td>)}</tr>
      </tbody></table>
    </div>
  );
}
