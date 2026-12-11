export const ORDER_STATUS: Record<string, string> = {
  draft: 'Черновик',
  submitted: 'Отправлен',
  needs_approval: 'На согласовании',
  confirmed: 'Подтверждён',
  invoiced: 'Счёт выставлен',
  shipped: 'Отгружен',
  closed: 'Закрыт',
  rejected: 'Отклонён',
  cancelled: 'Отменён',
};

export const ORDER_TONE: Record<string, string> = {
  draft: 'muted', submitted: 'info', needs_approval: 'warn', confirmed: 'info',
  invoiced: 'accent', shipped: 'ok', closed: 'muted', rejected: 'bad', cancelled: 'muted',
};

export const PAYMENT_STATUS: Record<string, string> = {
  unpaid: 'Не оплачен',
  partial: 'Оплачен частично',
  paid: 'Оплачен',
};

export const PAYMENT_TONE: Record<string, string> = { unpaid: 'muted', partial: 'warn', paid: 'ok' };

export const DOC_KIND: Record<string, string> = {
  invoice: 'Счёт на оплату',
  shipment: 'Накладная (З-2)',
  ttn: 'ТТН',
  spec: 'Спецификация',
  spec_final: 'Итоговая спецификация',
  commercial_invoice: 'Инвойс',
  packing_list: 'Упаковочный лист',
  esf: 'ЭСФ',
  snt: 'СНТ',
};

export const CLIENT_ROLE: Record<string, string> = {
  owner: 'Руководитель',
  buyer: 'Закупщик',
  accountant: 'Бухгалтер',
};

export const ROLE: Record<string, string> = { admin: 'Администратор', manager: 'Менеджер', client: 'Контрагент' };

export const FILE_CATEGORY: Record<string, string> = {
  contract: 'Договор',
  supplement: 'Доп. соглашение',
  other: 'Прочее',
};

export const AGREEMENT_STATUS: Record<string, string> = {
  draft: 'Черновик',
  sent: 'Отправлено',
  counter: 'Встречное предложение',
  accepted_one: 'Принято одной стороной',
  agreed: 'Согласовано',
  rejected: 'Отклонено',
  cancelled: 'Отменено',
};

export const AGREEMENT_ACTION: Record<string, string> = {
  propose: 'Предложение',
  counter: 'Встречное предложение',
  accept: 'Принято',
  reject: 'Отклонено',
  cancel: 'Отменено',
  comment: 'Комментарий',
};

/** Бухгалтерские документы из 1С — раздел «Финансы». Спецификации, инвойсы и упаковочные листы собирает портал. */
export const ACCOUNTING_DOC_KINDS = ['invoice', 'shipment', 'ttn', 'esf', 'snt'];

/** Коды ошибок обмена из 1С (docs/API-1C.md) — понятным языком и что делать. */
export const EXCHANGE_ERROR: Record<string, { label: string; hint: string }> = {
  contract_not_found: { label: 'Договор не найден в 1С', hint: 'Проверьте, что договор есть в 1С и выгружен на портал, затем повторите.' },
  contract_closed: { label: 'Договор закрыт в 1С', hint: 'Откройте договор в 1С или оформите заказ по действующему договору, затем повторите.' },
  product_not_found: { label: 'Товар не найден в 1С', hint: 'Проверьте номенклатуру в 1С (возможно, помечена на удаление), затем повторите.' },
  price_mismatch: { label: 'Цена не совпадает с 1С', hint: 'Сверьте тип цен договора и цены на дату заказа, затем повторите.' },
  posting_error: { label: '1С не смогла провести счёт', hint: 'Подробности — в тексте ошибки. Исправьте в 1С и повторите.' },
};
