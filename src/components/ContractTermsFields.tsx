'use client';
import { useState } from 'react';
import { BONUS_BASE, BONUS_KINDS, CONTRACT_KINDS, CURRENCIES, DELIVERY, PAYMENT } from '@/lib/portal/terms';

/** Поля договора: тип, условия оплаты и доставки, товарно-кредитный лимит, бонусы сети. Видны только нужные. */
export function ContractTermsFields() {
  const [kind, setKind] = useState('distributor');
  const [payment, setPayment] = useState('prepay');
  const external = kind === 'external';
  const network = kind === 'supply' || kind === 'external';
  return (
    <div className="stack" style={{ gap: 12 }}>
      <label className="field">Тип договора
        <select name="kind" value={kind} onChange={(e) => setKind(e.target.value)}>
          {Object.entries(CONTRACT_KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </label>
      {external && (
        <>
          <p className="small muted" style={{ margin: 0 }}>
            Договор по шаблону контрагента подписывается вне портала и прикрепляется файлом. На портале — только условия сотрудничества,
            без юридической силы. Номер и дата — точно как в подписываемом договоре.
          </p>
          <div className="form-grid">
            <label className="field">№ договора<input name="number" required maxLength={100} /></label>
            <label className="field">Дата договора<input type="date" name="contract_date" required /></label>
          </div>
        </>
      )}
      <div className="form-grid">
        <label className="field">Оплата
          <select name="payment" value={payment} onChange={(e) => setPayment(e.target.value)}>
            {Object.entries(PAYMENT).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
        {payment !== 'prepay' && (
          <label className="field">{payment === 'deferral' ? 'Отсрочка, дней' : 'Оплата каждые, дней'}
            <input name="days" inputMode="numeric" required defaultValue={payment === 'deferral' ? 30 : 14} style={{ width: 100 }} />
          </label>
        )}
        <label className="field">Доставка
          <select name="delivery" defaultValue="pickup">
            {Object.entries(DELIVERY).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
        <label className="field">Товарно-кредитный лимит
          <input name="credit_limit" inputMode="decimal" placeholder="без лимита" />
        </label>
        <label className="field">Валюта
          <select name="currency" defaultValue="KZT">{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select>
        </label>
      </div>
      {network && (
        <fieldset className="stack" style={{ gap: 8, border: '1px solid var(--line)', borderRadius: 8, padding: 12 }}>
          <legend className="small" style={{ fontWeight: 600, padding: '0 6px' }}>Коммерческие условия сети (бонусы, %)</legend>
          {(Object.keys(BONUS_KINDS) as (keyof typeof BONUS_KINDS)[]).map((k) => (
            <div key={k} className="row" style={{ gap: 8 }}>
              {k === 'other'
                ? <input name="b_other_name" placeholder="Другой бонус: название" maxLength={100} style={{ width: 200 }} />
                : <span className="small" style={{ width: 200 }}>{BONUS_KINDS[k]}</span>}
              <input name={`b_${k}_pct`} inputMode="decimal" placeholder="%" style={{ width: 70 }} aria-label={`${BONUS_KINDS[k]}, %`} />
              <select name={`b_${k}_base`} defaultValue="sell_in" aria-label={`${BONUS_KINDS[k]}: база`}>
                {Object.entries(BONUS_BASE).map(([b, l]) => <option key={b} value={b}>{l}</option>)}
              </select>
            </div>
          ))}
          <p className="small muted" style={{ margin: 0 }}>Пусто — бонуса нет. Бонусы — расходы на сотрудничество с сетью: они закладываются в цену канала и попадают в маркетинг.</p>
        </fieldset>
      )}
    </div>
  );
}
