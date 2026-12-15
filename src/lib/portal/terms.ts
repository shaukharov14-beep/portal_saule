// Условия работы в договоре портала и подбор канала цены по ним. Без обращений к базе — годится и для форм.

export const CONTRACT_KINDS = {
  distributor: 'Дистрибьюторский договор (наш образец)',
  supply: 'Договор поставки (наш образец)',
  stm: 'Договор поставки СТМ / контрактного производства',
  external: 'Договор поставки по шаблону контрагента',
} as const;
export type ContractKind = keyof typeof CONTRACT_KINDS;
export const isKind = (k: unknown): k is ContractKind => typeof k === 'string' && k in CONTRACT_KINDS;

export const PAYMENT = { prepay: 'Предоплата 100%', deferral: 'Отсрочка платежа', consignment: 'Реализация' } as const;
export const DELIVERY = { pickup: 'Самовывоз', factory: 'Доставка завода' } as const;
export type Payment = keyof typeof PAYMENT;
export type Delivery = keyof typeof DELIVERY;

export const BONUS_KINDS = { retro: 'Ретро-бонус', logistic: 'Логистический бонус', promo: 'Акционный бонус', other: 'Другой бонус' } as const;
export const BONUS_BASE = { sell_in: 'от sell-in (наши отгрузки)', sell_out: 'от sell-out (продажи с полок)' } as const;
export type Bonus = { kind: keyof typeof BONUS_KINDS; name: string; pct: number; base: keyof typeof BONUS_BASE };

export type Terms = {
  payment: Payment;
  days: number;               // отсрочка — дней с отгрузки; реализация — оплата каждые N дней
  delivery: Delivery;
  credit_limit: number | null; // товарно-кредитный лимит
  currency: string;
  bonuses: Bonus[];           // коммерческие условия сети
};

export const CURRENCIES = ['KZT', 'USD', 'RUB', 'CNY'];

const num = (v: FormDataEntryValue | null) => {
  const s = String(v ?? '').replace(/[\s ₸]/g, '').replace(',', '.');
  return s === '' ? null : Number(s);
};

export class TermsError extends Error {}

/** Условия из формы составления договора: поля payment, days, delivery, credit_limit, currency, b_<вид>_pct/base, b_other_name. */
export function termsFromForm(form: FormData): Terms {
  const payment = String(form.get('payment') ?? '');
  const delivery = String(form.get('delivery') ?? '');
  if (!(payment in PAYMENT)) throw new TermsError('Выберите условия оплаты');
  if (!(delivery in DELIVERY)) throw new TermsError('Выберите условия доставки');
  let days = 0;
  if (payment !== 'prepay') {
    const d = num(form.get('days'));
    if (d === null || !Number.isInteger(d) || d < 1 || d > 365) {
      throw new TermsError(payment === 'deferral' ? 'Отсрочка — целое число дней от 1 до 365' : 'Реализация — оплата каждые N дней: укажите N от 1 до 365');
    }
    days = d;
  }
  const limit = num(form.get('credit_limit'));
  if (limit !== null && (!Number.isFinite(limit) || limit < 0)) throw new TermsError('Товарно-кредитный лимит — сумма числом');
  const currency = String(form.get('currency') ?? 'KZT').toUpperCase();
  if (!CURRENCIES.includes(currency)) throw new TermsError('Валюта: KZT, USD, RUB или CNY');
  const bonuses: Bonus[] = [];
  for (const kind of Object.keys(BONUS_KINDS) as Bonus['kind'][]) {
    const pct = num(form.get(`b_${kind}_pct`));
    if (pct === null || pct === 0) continue;
    if (!Number.isFinite(pct) || pct < 0 || pct > 50) throw new TermsError(`${BONUS_KINDS[kind]}: процент от 0 до 50`);
    const base = String(form.get(`b_${kind}_base`) ?? 'sell_in');
    if (!(base in BONUS_BASE)) throw new TermsError(`${BONUS_KINDS[kind]}: выберите, от чего считается процент`);
    const name = kind === 'other' ? String(form.get('b_other_name') ?? '').trim().slice(0, 100) : '';
    if (kind === 'other' && !name) throw new TermsError('Другой бонус: укажите название');
    bonuses.push({ kind, name, pct: Math.round(pct * 100) / 100, base: base as Bonus['base'] });
  }
  return {
    payment: payment as Payment, days, delivery: delivery as Delivery,
    credit_limit: limit === null || limit === 0 ? null : Math.round(limit * 100) / 100, currency, bonuses,
  };
}

/** Условия из базы (jsonb): старые договоры без структуры — null. */
export function readTerms(raw: unknown): Terms | null {
  const t = raw as Partial<Terms> | null;
  if (!t || !t.payment || !(t.payment in PAYMENT) || !t.delivery) return null;
  return {
    payment: t.payment, days: Number(t.days) || 0, delivery: t.delivery as Delivery,
    credit_limit: t.credit_limit ?? null, currency: t.currency ?? 'KZT', bonuses: Array.isArray(t.bonuses) ? t.bonuses : [],
  };
}

const money = (n: number, cur: string) => `${n.toLocaleString('ru-RU', { maximumFractionDigits: 2 }).replace(/ /g, ' ')} ${cur === 'KZT' ? '₸' : cur}`;

export const bonusLabel = (b: Bonus) => (b.kind === 'other' ? b.name : BONUS_KINDS[b.kind]);

/** Коротко для таблиц: «Отсрочка 30 дн. · доставка завода · лимит 5 000 000 ₸». */
export function termsShort(t: Terms): string {
  const pay = t.payment === 'prepay' ? 'Предоплата' : t.payment === 'deferral' ? `Отсрочка ${t.days} дн.` : `Реализация, оплата каждые ${t.days} дн.`;
  return [pay, DELIVERY[t.delivery].toLowerCase(), t.credit_limit ? `лимит ${money(t.credit_limit, t.currency)}` : '',
    t.bonuses.length ? `бонусы ${t.bonuses.map((b) => `${bonusLabel(b).toLowerCase()} ${b.pct}%`).join(', ')}` : '']
    .filter(Boolean).join(' · ');
}

/** Текст условий для договора: {{условия_оплаты}}, {{условия_доставки}}, {{коммерческие_условия}}. */
export function termsText(t: Terms) {
  let payment = t.payment === 'prepay'
    ? 'Покупатель оплачивает Товар 100% предоплатой по счёту Поставщика до отгрузки.'
    : t.payment === 'deferral'
      ? `Покупатель оплачивает Товар в течение ${t.days} календарных дней с даты отгрузки (отсрочка платежа).`
      : `Товар передаётся Покупателю на реализацию. Покупатель оплачивает реализованный Товар каждые ${t.days} календарных дней.`;
  if (t.credit_limit) payment += ` Товарно-кредитный лимит Покупателя — ${money(t.credit_limit, t.currency)}.`;
  const delivery = t.delivery === 'pickup'
    ? 'Самовывоз со склада Поставщика в г. Тараз транспортом Покупателя.'
    : 'Доставка транспортом Поставщика до склада Покупателя.';
  const bonuses = t.bonuses.length
    ? t.bonuses.map((b) => `${bonusLabel(b)} — ${b.pct}% ${BONUS_BASE[b.base]}.`).join(' ')
    : 'Бонусы не предусмотрены.';
  return { payment, delivery, bonuses };
}

// ───────── Подбор канала ─────────

export type ChannelTerms = { kinds?: ContractKind[]; payment?: Payment[]; delivery?: Delivery[]; bonuses?: boolean };

/** Канал подбирается сам, только если у него задано хоть одно условие. */
export const channelAuto = (c: ChannelTerms | null | undefined) =>
  !!c && ((c.kinds?.length ?? 0) + (c.payment?.length ?? 0) + (c.delivery?.length ?? 0) > 0 || c.bonuses !== undefined);

export function channelMatches(c: ChannelTerms, kind: ContractKind, t: Terms): boolean {
  if (!channelAuto(c)) return false;
  if (c.kinds?.length && !c.kinds.includes(kind)) return false;
  if (c.payment?.length && !c.payment.includes(t.payment)) return false;
  if (c.delivery?.length && !c.delivery.includes(t.delivery)) return false;
  if (c.bonuses === true && t.bonuses.length === 0) return false;
  if (c.bonuses === false && t.bonuses.length > 0) return false;
  return true;
}

/** Каналы, подходящие договору. Цены каналов — в тенге: договор в другой валюте сам не подбирается. */
export function pickChannels<C extends { terms: ChannelTerms; active: boolean }>(channels: C[], kind: ContractKind, t: Terms): C[] {
  if (t.currency !== 'KZT') return [];
  return channels.filter((c) => c.active && channelMatches(c.terms, kind, t));
}

export function channelTermsFromForm(form: FormData): ChannelTerms {
  const list = <T extends string>(key: string, allowed: Record<T, string>) =>
    form.getAll(key).map(String).filter((v): v is T => v in allowed);
  const b = String(form.get('t_bonuses') ?? '');
  const out: ChannelTerms = {};
  const kinds = list('t_kinds', CONTRACT_KINDS), payment = list('t_payment', PAYMENT), delivery = list('t_delivery', DELIVERY);
  if (kinds.length) out.kinds = kinds as ContractKind[];
  if (payment.length) out.payment = payment as Payment[];
  if (delivery.length) out.delivery = delivery as Delivery[];
  if (b === 'yes') out.bonuses = true;
  if (b === 'no') out.bonuses = false;
  return out;
}

export function channelTermsShort(c: ChannelTerms | null | undefined): string {
  if (!channelAuto(c)) return 'только вручную';
  const parts = [
    c!.kinds?.length ? c!.kinds.map((k) => CONTRACT_KINDS[k].replace(/ \(.*\)$/, '').replace('Договор поставки по шаблону контрагента', 'шаблон контрагента').toLowerCase()).join(' / ') : '',
    c!.payment?.length ? c!.payment.map((p) => PAYMENT[p].toLowerCase()).join(' / ') : '',
    c!.delivery?.length ? c!.delivery.map((d) => DELIVERY[d].toLowerCase()).join(' / ') : '',
    c!.bonuses === true ? 'с бонусами сети' : c!.bonuses === false ? 'без бонусов' : '',
  ];
  return parts.filter(Boolean).join(' · ');
}
