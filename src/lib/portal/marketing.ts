// Маркетинговые соглашения обеих сторон: создание, согласование (принять / встречное / отклонить),
// отмена, отчёты об исполнении бюджетных соглашений, выполнение обязательства по объёму.
import type { Sql } from '../db';
import type { User } from '../auth';
import { FileError, saveUpload } from '../files';
import { fmtMoney, toCents, todayKz } from '../money';
import { PortalError } from './orders';
import { unitWeight } from './packaging';

export type KindMeta = {
  label: string;
  short: string;
  hint: string;
  pct?: boolean;          // скидка в %
  prices?: boolean;       // цены по товарам
  budget?: boolean;       // бюджетный вид (в маркетинговые затраты)
  sampling?: boolean;
  commitment?: boolean;   // обязательство клиента по объёму закупки
  products?: boolean;     // выбор товаров
  expense?: string;       // вид в журнале маркетинговых затрат
};

export const KINDS: Record<string, KindMeta> = {
  discount: { label: 'Скидка на закупку, %', short: 'Скидка', hint: 'Скидка от цены договора на товары, группы или весь ассортимент. Клиент обязуется закупить объём.', pct: true, commitment: true, products: true },
  special_price: { label: 'Спеццена на товары', short: 'Спеццена', hint: 'Фиксированная цена закупки на конкретные позиции в период. Клиент обязуется закупить объём.', prices: true, commitment: true, products: true },
  ad_compensation: { label: 'Компенсация рекламы', short: 'Реклама', hint: 'Клиент инвестирует в рекламу (билборды, радио, соцсети, брендирование) — фабрика компенсирует в пределах бюджета.', budget: true, expense: 'advertising' },
  staff_motivation: { label: 'Мотивация сотрудников клиента', short: 'Мотивация', hint: 'Премии торговым представителям и супервайзерам клиента за продажи продукции «Сауле».', budget: true, expense: 'motivation' },
  loyalty: { label: 'Накопительная система для точек', short: 'Накопительная', hint: 'Бонусы торговым точкам клиента за объём закупок продукции «Сауле» за период.', budget: true, expense: 'loyalty', products: true },
  promo_price: { label: 'Акционные цены в накладной', short: 'Акц. цены', hint: 'Клиент продаёт точкам по акционной цене, фабрика компенсирует разницу в пределах бюджета.', budget: true, prices: true, products: true, expense: 'promo_price' },
  sampling: { label: 'Семплинг в точках', short: 'Семплинг', hint: 'Бесплатные образцы в торговые точки: единиц на точку × количество точек.', budget: true, sampling: true, products: true, expense: 'sampling' },
};

export const COMMIT_UNIT: Record<string, string> = { kg: 'кг', unit: 'ед.', amount: 'в валюте договора' };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f-]{36}$/i;
const dec = (raw: FormDataEntryValue | null, max = 15) => {
  const s = String(raw ?? '').replace(/\s/g, '').replace(',', '.');
  if (!s) return null;
  if (!new RegExp(`^\\d{1,${max - 2}}(\\.\\d{1,3})?$`).test(s)) return 'bad';
  return s;
};
const txt = (form: FormData, k: string, max: number) => String(form.get(k) ?? '').replace(/[ \t]+/g, ' ').trim().slice(0, max) || null;
const day = (d: Date | string) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
type Side = 'client' | 'factory';
const sideOf = (u: User): Side => (u.role === 'client' ? 'client' : 'factory');

type Terms = {
  kind: string; title: string; description: string | null; valid_from: string; valid_to: string;
  value_pct: string | null; scope: 'sku' | 'group' | 'all'; budget_kzt: string | null;
  commit_qty: string | null; commit_unit: string | null; units_per_outlet: number | null; outlets: number | null;
  items: { product_id?: string; group_guid_1c?: string; price?: string | null }[];
  contract_ids: string[];
};

/** Разбор формы соглашения (создание и встречное предложение используют одни поля). */
function parseTerms(form: FormData, kind: string): Terms {
  const meta = KINDS[kind];
  if (!meta) throw new PortalError('Выберите вид соглашения');
  const title = txt(form, 'title', 200) ?? meta.label;
  const from = String(form.get('valid_from') ?? '');
  const to = String(form.get('valid_to') ?? '');
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) throw new PortalError('Укажите период действия');
  if (to < from) throw new PortalError('Период: дата окончания раньше начала');

  let value_pct: string | null = null;
  if (meta.pct) {
    value_pct = dec(form.get('value_pct'), 6);
    if (!value_pct || value_pct === 'bad' || Number(value_pct) <= 0 || Number(value_pct) >= 100) throw new PortalError('Скидка — от 0,01 до 99,99 %');
  }
  let budget_kzt: string | null = null;
  if (meta.budget) {
    budget_kzt = dec(form.get('budget_kzt'));
    if (!budget_kzt || budget_kzt === 'bad' || Number(budget_kzt) <= 0) throw new PortalError('Укажите бюджет в тенге');
  }
  let commit_qty: string | null = null;
  let commit_unit: string | null = null;
  if (meta.commitment) {
    commit_qty = dec(form.get('commit_qty'));
    if (commit_qty === 'bad') throw new PortalError('Обязательство по объёму — число');
    if (commit_qty && Number(commit_qty) > 0) {
      commit_unit = String(form.get('commit_unit') ?? 'kg');
      if (!(commit_unit in COMMIT_UNIT)) throw new PortalError('Выберите единицу обязательства');
    } else commit_qty = null;
  }
  let units_per_outlet: number | null = null;
  let outlets: number | null = null;
  if (meta.sampling) {
    units_per_outlet = Number(form.get('units_per_outlet'));
    outlets = Number(form.get('outlets'));
    if (!Number.isInteger(units_per_outlet) || units_per_outlet <= 0) throw new PortalError('Семплинг: единиц на одну точку — целое число');
    if (!Number.isInteger(outlets) || outlets <= 0) throw new PortalError('Семплинг: количество точек — целое число');
  }

  const items: Terms['items'] = [];
  let scope: Terms['scope'] = 'all';
  if (meta.prices) {
    scope = 'sku';
    for (const [k, v] of form.entries()) {
      if (!k.startsWith('price_') || !UUID_RE.test(k.slice(6))) continue;
      const p = dec(v);
      if (p === 'bad') throw new PortalError('Цена — число, например 495 или 1.25');
      if (p && Number(p) > 0) items.push({ product_id: k.slice(6), price: p });
    }
    if (items.length === 0) throw new PortalError('Укажите цену хотя бы для одного товара');
  } else if (meta.pct) {
    scope = (['sku', 'group', 'all'].includes(String(form.get('scope'))) ? String(form.get('scope')) : 'all') as Terms['scope'];
    if (scope === 'sku') for (const v of form.getAll('product')) if (UUID_RE.test(String(v))) items.push({ product_id: String(v) });
    if (scope === 'group') for (const v of form.getAll('group')) if (String(v)) items.push({ group_guid_1c: String(v).slice(0, 100) });
    if (scope !== 'all' && items.length === 0) throw new PortalError(scope === 'sku' ? 'Отметьте товары' : 'Отметьте группы товаров');
  } else if (meta.products) {
    for (const v of form.getAll('product')) if (UUID_RE.test(String(v))) items.push({ product_id: String(v) });
    scope = items.length ? 'sku' : 'all';
  }
  const contract_ids = form.getAll('contract').map(String).filter((v) => UUID_RE.test(v));
  if ((meta.pct || meta.prices) && !meta.budget && contract_ids.length === 0) throw new PortalError('Отметьте договоры, по которым действует соглашение');

  return {
    kind, title, description: txt(form, 'description', 2000), valid_from: from, valid_to: to, value_pct, scope, budget_kzt,
    commit_qty, commit_unit, units_per_outlet, outlets, items, contract_ids,
  };
}

async function writeItems(tx: Sql, agreementId: string, t: Terms) {
  await tx`delete from agreement_items where agreement_id = ${agreementId}`;
  for (const i of t.items) {
    await tx`insert into agreement_items (agreement_id, product_id, group_guid_1c, price)
             values (${agreementId}, ${i.product_id ?? null}, ${i.group_guid_1c ?? null}, ${i.price ?? null})`;
  }
}

/** Краткое описание условий для истории согласования. */
function termsNote(t: Pick<Terms, 'kind' | 'value_pct' | 'budget_kzt' | 'commit_qty' | 'commit_unit' | 'units_per_outlet' | 'outlets' | 'items'>) {
  const p: string[] = [];
  if (t.value_pct) p.push(`скидка ${t.value_pct}%`);
  if (KINDS[t.kind]?.prices) p.push(`цены на ${t.items.length} поз.`);
  if (t.budget_kzt) p.push(`бюджет ${fmtMoney(t.budget_kzt, 'KZT')}`);
  if (t.units_per_outlet) p.push(`${t.units_per_outlet} ед. × ${t.outlets} точек`);
  if (t.commit_qty) p.push(`обязательство ${t.commit_qty} ${COMMIT_UNIT[t.commit_unit!]}`);
  return p.join(', ');
}

/** Новое соглашение. Инициатор согласен с условиями сразу; ждём вторую сторону. */
export async function createAgreement(sql: Sql, user: User, counterpartyId: string, form: FormData) {
  const kind = String(form.get('kind') ?? '');
  const t = parseTerms(form, kind);
  const side = sideOf(user);
  return sql.begin(async (tx) => {
    const [cp] = await tx`select id from counterparties where id = ${counterpartyId} and tenant_id = ${user.tenant_id}`;
    if (!cp) throw new PortalError('Контрагент не найден');
    if (t.contract_ids.length) {
      const ok = await tx`select id from contracts where id = any(${t.contract_ids}::uuid[]) and counterparty_id = ${counterpartyId} and active`;
      if (ok.length !== t.contract_ids.length) throw new PortalError('Договор не найден или не действует');
    }
    if (t.items.some((i) => i.product_id)) {
      const ids = [...new Set(t.items.flatMap((i) => (i.product_id ? [i.product_id] : [])))];
      const ok = await tx`select id from products where id = any(${ids}::uuid[]) and tenant_id = ${user.tenant_id}`;
      if (ok.length !== ids.length) throw new PortalError('Часть товаров не найдена');
    }
    const [{ n }] = await tx`select nextval('agreement_number_seq') as n`;
    const number = `С-${todayKz().slice(0, 4)}-${String(n).padStart(4, '0')}`;
    const [a] = await tx`
      insert into agreements (tenant_id, number, counterparty_id, kind, scope, value_pct, valid_from, valid_to, status, initiator,
                              client_accepted_at, factory_accepted_at, title, description, budget_kzt, commit_qty, commit_unit,
                              units_per_outlet, outlets, created_by)
      values (${user.tenant_id}, ${number}, ${counterpartyId}, ${kind}, ${t.scope}, ${t.value_pct}, ${t.valid_from}, ${t.valid_to},
              'sent', ${side}, ${side === 'client' ? tx`now()` : null}, ${side === 'factory' ? tx`now()` : null},
              ${t.title}, ${t.description}, ${t.budget_kzt}, ${t.commit_qty}, ${t.commit_unit}, ${t.units_per_outlet}, ${t.outlets},
              ${user.user_id})
      returning id, number`;
    for (const c of t.contract_ids) await tx`insert into agreement_contracts (agreement_id, contract_id) values (${a.id}, ${c})`;
    await writeItems(tx as unknown as Sql, a.id, t);
    await tx`insert into agreement_messages (agreement_id, author_user_id, action, proposed_pct, proposed_from, proposed_to, body)
             values (${a.id}, ${user.user_id}, 'propose', ${t.value_pct}, ${t.valid_from}, ${t.valid_to},
                     ${[termsNote(t), t.description].filter(Boolean).join('. ') || null})`;
    return a.number as string;
  });
}

async function lockAgreement(tx: Sql, user: User, number: string) {
  const [a] = await tx`
    select * from agreements where tenant_id = ${user.tenant_id} and number = ${number}
      ${user.role === 'client' ? tx`and counterparty_id = ${user.counterparty_id}` : tx``}
    for update`;
  if (!a) throw new PortalError('Соглашение не найдено');
  return a;
}

/** Чья очередь: сторона, которая ещё не согласилась с текущими условиями. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function waitingFor(a: Record<string, any>): Side | null {
  if (!['sent', 'counter', 'accepted_one'].includes(a.status)) return null;
  if (!a.client_accepted_at) return 'client';
  if (!a.factory_accepted_at) return 'factory';
  return null;
}

/** После согласования бюджетного соглашения — строка в маркетинговых затратах (план = бюджет). */
async function planExpense(tx: Sql, a: Record<string, unknown>, user: User) {
  const meta = KINDS[a.kind as string];
  if (!meta?.budget || !a.budget_kzt) return;
  await tx`
    insert into marketing_expenses (tenant_id, counterparty_id, title, kind, period_from, period_to, amount_kzt, status, comment, created_by, agreement_id)
    values (${a.tenant_id as string}, ${a.counterparty_id as string}, ${`${a.number}: ${a.title ?? meta.label}`}, ${meta.expense!},
            ${a.valid_from as string}, ${a.valid_to as string}, ${a.budget_kzt as string}, 'plan',
            ${'Создано по согласованному соглашению; факт — по принятым отчётам'}, ${user.user_id}, ${a.id as string})
    on conflict do nothing`;
}

export async function acceptAgreement(sql: Sql, user: User, number: string, comment: string | null) {
  await sql.begin(async (tx) => {
    const a = await lockAgreement(tx as unknown as Sql, user, number);
    const side = sideOf(user);
    if (waitingFor(a) !== side) throw new PortalError('Сейчас соглашение ждёт решения другой стороны');
    const both = side === 'client' ? !!a.factory_accepted_at : !!a.client_accepted_at;
    const [u] = await tx`
      update agreements set
        ${side === 'client' ? tx`client_accepted_at = now()` : tx`factory_accepted_at = now()`},
        status = ${both ? 'agreed' : a.status}, updated_at = now()
      where id = ${a.id} returning *`;
    await tx`insert into agreement_messages (agreement_id, author_user_id, action, body)
             values (${a.id}, ${user.user_id}, 'accept', ${comment})`;
    if (both) await planExpense(tx as unknown as Sql, u, user);
  });
}

export async function rejectAgreement(sql: Sql, user: User, number: string, comment: string) {
  if (!comment.trim()) throw new PortalError('Укажите причину — её увидит другая сторона');
  await sql.begin(async (tx) => {
    const a = await lockAgreement(tx as unknown as Sql, user, number);
    if (waitingFor(a) !== sideOf(user)) throw new PortalError('Сейчас соглашение ждёт решения другой стороны');
    await tx`update agreements set status = 'rejected', updated_at = now() where id = ${a.id}`;
    await tx`insert into agreement_messages (agreement_id, author_user_id, action, body) values (${a.id}, ${user.user_id}, 'reject', ${comment.trim()})`;
  });
}

/** Встречное предложение: новые условия, согласие этой стороны, вторая сторона решает заново. */
export async function counterAgreement(sql: Sql, user: User, number: string, form: FormData) {
  await sql.begin(async (tx) => {
    const a = await lockAgreement(tx as unknown as Sql, user, number);
    const side = sideOf(user);
    if (waitingFor(a) !== side) throw new PortalError('Сейчас соглашение ждёт решения другой стороны');
    // Охват и договоры не меняются: встречное — про цифры и период.
    const contracts = await tx`select contract_id from agreement_contracts where agreement_id = ${a.id}`;
    const old = await tx`select product_id, group_guid_1c from agreement_items where agreement_id = ${a.id}`;
    const f = new FormData();
    for (const [k, v] of form.entries()) f.append(k, v);
    f.set('scope', a.scope);
    for (const c of contracts) f.append('contract', c.contract_id);
    if (!KINDS[a.kind].prices) for (const i of old) i.product_id ? f.append('product', i.product_id) : f.append('group', i.group_guid_1c);
    const t = parseTerms(f, a.kind);
    await tx`
      update agreements set value_pct = ${t.value_pct}, valid_from = ${t.valid_from}, valid_to = ${t.valid_to},
             budget_kzt = ${t.budget_kzt}, commit_qty = ${t.commit_qty}, commit_unit = ${t.commit_unit},
             units_per_outlet = ${t.units_per_outlet}, outlets = ${t.outlets}, status = 'counter',
             client_accepted_at = ${side === 'client' ? tx`now()` : null},
             factory_accepted_at = ${side === 'factory' ? tx`now()` : null}, updated_at = now()
      where id = ${a.id}`;
    if (KINDS[a.kind].prices) await writeItems(tx as unknown as Sql, a.id, t);
    await tx`insert into agreement_messages (agreement_id, author_user_id, action, proposed_pct, proposed_from, proposed_to, body)
             values (${a.id}, ${user.user_id}, 'counter', ${t.value_pct}, ${t.valid_from}, ${t.valid_to},
                     ${[termsNote(t), txt(form, 'comment', 1000)].filter(Boolean).join('. ') || null})`;
  });
}

/**
 * Отмена. До согласования — отзыв инициатором. Согласованное отменяет фабрика с даты (не задним числом):
 * заказы с более ранней датой сохраняют скидку, план затрат обрезается.
 */
export async function cancelAgreement(sql: Sql, user: User, number: string, comment: string, from: string | null) {
  await sql.begin(async (tx) => {
    const a = await lockAgreement(tx as unknown as Sql, user, number);
    const side = sideOf(user);
    if (a.status === 'agreed') {
      if (side !== 'factory') throw new PortalError('Согласованное соглашение отменяет фабрика — напишите менеджеру');
      if (!comment.trim()) throw new PortalError('Укажите причину отмены');
      const d = from && DATE_RE.test(from) ? from : todayKz();
      if (d < todayKz()) throw new PortalError('Отменить можно с сегодняшнего дня или позже');
      if (a.cancelled_from) throw new PortalError('Соглашение уже отменено');
      await tx`update agreements set cancelled_from = ${d}, updated_at = now() where id = ${a.id}`;
      await tx`update marketing_expenses set period_to = greatest(period_from, ${d}::date - 1), updated_at = now()
               where agreement_id = ${a.id} and status = 'plan' and deleted_at is null and period_to >= ${d}::date`;
      await tx`insert into agreement_messages (agreement_id, author_user_id, action, body)
               values (${a.id}, ${user.user_id}, 'cancel', ${`С ${d.split('-').reverse().join('.')}: ${comment.trim()}`})`;
      return;
    }
    if (!['sent', 'counter', 'accepted_one'].includes(a.status)) throw new PortalError('Соглашение уже закрыто');
    if (a.initiator !== side) throw new PortalError('Отозвать предложение может только его автор; вы можете отклонить его');
    await tx`update agreements set status = 'cancelled', updated_at = now() where id = ${a.id}`;
    await tx`insert into agreement_messages (agreement_id, author_user_id, action, body)
             values (${a.id}, ${user.user_id}, 'cancel', ${comment.trim() || 'Предложение отозвано'})`;
  });
}

export async function commentAgreement(sql: Sql, user: User, number: string, comment: string) {
  if (!comment.trim()) throw new PortalError('Напишите комментарий');
  await sql.begin(async (tx) => {
    const a = await lockAgreement(tx as unknown as Sql, user, number);
    await tx`insert into agreement_messages (agreement_id, author_user_id, action, body) values (${a.id}, ${user.user_id}, 'comment', ${comment.trim().slice(0, 1000)})`;
  });
}

// ───────── Отчёты об исполнении бюджетных соглашений ─────────

export async function submitReport(sql: Sql, user: User, number: string, form: FormData) {
  const amount = dec(form.get('amount_kzt'));
  if (!amount || amount === 'bad' || Number(amount) <= 0) throw new PortalError('Укажите сумму к компенсации в тенге');
  const comment = txt(form, 'comment', 2000);
  const files = form.getAll('files').filter((f): f is File => f instanceof File && f.size > 0).slice(0, 5);
  if (files.length === 0) throw new PortalError('Приложите подтверждение: фото, акты, чеки (до 5 файлов)');
  try {
    await sql.begin(async (tx) => {
      const a = await lockAgreement(tx as unknown as Sql, user, number);
      if (!KINDS[a.kind]?.budget) throw new PortalError('Отчёт нужен только по бюджетным соглашениям');
      if (a.status !== 'agreed') throw new PortalError('Отчитаться можно по согласованному соглашению');
      if (todayKz() < day(a.valid_from)) throw new PortalError('Соглашение ещё не началось');
      const [s] = await tx`select coalesce(sum(amount_kzt), 0) as used from agreement_reports
                           where agreement_id = ${a.id} and status in ('submitted', 'accepted')`;
      if (toCents(String(s.used)) + toCents(amount) > toCents(String(a.budget_kzt))) {
        throw new PortalError(`Сумма больше остатка бюджета: использовано и на проверке ${fmtMoney(String(s.used), 'KZT')} из ${fmtMoney(String(a.budget_kzt), 'KZT')}`);
      }
      const [r] = await tx`insert into agreement_reports (tenant_id, agreement_id, amount_kzt, comment, created_by)
                           values (${user.tenant_id}, ${a.id}, ${amount}, ${comment}, ${user.user_id}) returning id`;
      for (const f of files) {
        const fileId = await saveUpload(tx, user.tenant_id, f);
        await tx`insert into agreement_report_files (report_id, file_id) values (${r.id}, ${fileId})`;
      }
      await tx`insert into agreement_messages (agreement_id, author_user_id, action, body)
               values (${a.id}, ${user.user_id}, 'comment', ${`Отчёт об исполнении на ${fmtMoney(amount, 'KZT')}${comment ? `: ${comment}` : ''}`})`;
    });
  } catch (e) {
    if (e instanceof FileError) throw new PortalError(e.message);
    throw e;
  }
}

/** Решение по отчёту. Принятые отчёты — факт маркетинговых затрат по соглашению. */
export async function decideReport(sql: Sql, user: User, number: string, reportId: string, accept: boolean, decision: string) {
  if (!UUID_RE.test(reportId)) throw new PortalError('Отчёт не найден');
  if (!accept && !decision.trim()) throw new PortalError('Укажите причину — её увидит клиент');
  await sql.begin(async (tx) => {
    const a = await lockAgreement(tx as unknown as Sql, user, number);
    const [r] = await tx`select * from agreement_reports where id = ${reportId} and agreement_id = ${a.id} for update`;
    if (!r) throw new PortalError('Отчёт не найден');
    if (r.status !== 'submitted') throw new PortalError('По отчёту уже принято решение');
    await tx`update agreement_reports set status = ${accept ? 'accepted' : 'rejected'}, decision = ${decision.trim() || null},
                    decided_by = ${user.user_id}, decided_at = now() where id = ${r.id}`;
    if (accept) {
      const [s] = await tx`select sum(amount_kzt) as fact from agreement_reports where agreement_id = ${a.id} and status = 'accepted'`;
      await planExpense(tx as unknown as Sql, a, user);
      await tx`update marketing_expenses set status = 'fact', amount_kzt = ${s.fact}, updated_at = now(),
                      comment = 'Факт — сумма принятых отчётов по соглашению'
               where agreement_id = ${a.id} and deleted_at is null`;
    }
    await tx`insert into agreement_messages (agreement_id, author_user_id, action, body)
             values (${a.id}, ${user.user_id}, 'comment',
                     ${`Отчёт на ${fmtMoney(String(r.amount_kzt), 'KZT')} ${accept ? 'принят' : 'отклонён'}${decision.trim() ? `: ${decision.trim()}` : ''}`})`;
  });
}

// ───────── Выполнение обязательства по объёму ─────────

/**
 * Закупки клиента по товарам соглашения за период: отгрузки 1С, а пока их нет — заказы портала (кроме отменённых).
 * Возвращает факт в единице обязательства (кг, единицы или сумма в валюте договора).
 */
export async function commitmentProgress(sql: Sql, a: Record<string, unknown>) {
  if (!a.commit_qty || !a.commit_unit) return null;
  const items = await sql`select product_id, group_guid_1c from agreement_items where agreement_id = ${a.id as string}`;
  const pids = items.flatMap((i) => (i.product_id ? [i.product_id as string] : []));
  const groups = items.flatMap((i) => (i.group_guid_1c ? [i.group_guid_1c as string] : []));
  const cover = a.scope === 'all' ? sql`true`
    : sql`(p.id = any(${pids}::uuid[]) or p.group_guid_1c = any(${groups}::text[]))`;
  const to = a.cancelled_from && day(a.cancelled_from as string) <= day(a.valid_to as string) ? day(a.cancelled_from as string) : day(a.valid_to as string);
  let rows = await sql`
    select p.unit, p.weight_gross, p.weight_net, p.pack_qty, sl.qty, sl.amount
    from shipment_lines sl join documents d on d.id = sl.document_id join products p on p.id = sl.product_id
    where d.counterparty_id = ${a.counterparty_id as string} and d.kind = 'shipment' and not d.deleted
      and d.doc_date between ${day(a.valid_from as string)} and ${to} and ${cover}`;
  let source = 'отгрузки 1С';
  if (rows.length === 0) {
    rows = await sql`
      select p.unit, p.weight_gross, p.weight_net, p.pack_qty, l.qty, l.amount
      from order_lines l join orders o on o.id = l.order_id join products p on p.id = l.product_id
      where o.counterparty_id = ${a.counterparty_id as string} and o.status not in ('draft', 'rejected', 'cancelled')
        and o.order_date between ${day(a.valid_from as string)} and ${to} and ${cover}`;
    source = 'заказы портала';
  }
  let done = 0;
  for (const r of rows) {
    if (a.commit_unit === 'amount') done += Number(r.amount);
    else if (a.commit_unit === 'unit') done += Number(r.qty);
    else done += Number(r.qty) * (unitWeight({ ...r, boxes_per_pallet: null, box_volume_m3: null } as never) ?? 0);
  }
  const target = Number(a.commit_qty);
  const today = todayKz();
  const total = (Date.parse(to) - Date.parse(day(a.valid_from as string))) / 86400000 + 1;
  const passed = Math.min(total, Math.max(0, (Date.parse(today) - Date.parse(day(a.valid_from as string))) / 86400000 + 1));
  return { done, target, pct: target > 0 ? done / target : 0, timePct: total > 0 ? passed / total : 0, source, unit: a.commit_unit as string };
}

/** Остаток бюджета: принято, на проверке, свободно. */
export async function budgetUse(sql: Sql, agreementId: string, budget: string | null) {
  const [s] = await sql`
    select coalesce(sum(amount_kzt) filter (where status = 'accepted'), 0) as accepted,
           coalesce(sum(amount_kzt) filter (where status = 'submitted'), 0) as pending
    from agreement_reports where agreement_id = ${agreementId}`;
  const b = Number(budget ?? 0);
  return { budget: b, accepted: Number(s.accepted), pending: Number(s.pending), free: Math.max(0, b - Number(s.accepted) - Number(s.pending)) };
}

export async function listReports(sql: Sql, agreementId: string) {
  const reports = await sql`
    select r.*, p.full_name as author, d.full_name as decider from agreement_reports r
    left join profiles p on p.user_id = r.created_by left join profiles d on d.user_id = r.decided_by
    where r.agreement_id = ${agreementId} order by r.created_at`;
  const files = reports.length ? await sql`
    select rf.report_id, f.id, f.name from agreement_report_files rf join files f on f.id = rf.file_id
    where rf.report_id = any(${reports.map((r) => r.id)}::uuid[])` : [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return reports.map((r) => ({ ...r, files: files.filter((f) => f.report_id === r.id) }) as Record<string, any>);
}

/** Данные для формы: договоры, группы и товары с ценой по первому договору. */
export async function formData(sql: Sql, tenantId: string, counterpartyId: string) {
  const contracts = await sql`select id, number, currency, price_type_id from contracts
                              where counterparty_id = ${counterpartyId} and active order by currency = 'KZT' desc, number`;
  const groups = await sql`select group_guid_1c as guid, max(group_name) as name, count(*)::int as n from products
                           where tenant_id = ${tenantId} and active and group_guid_1c is not null group by group_guid_1c order by 2`;
  const pt = contracts.find((c) => c.price_type_id)?.price_type_id ?? null;
  const products = await sql`
    select p.id, p.name, p.sku, p.unit, p.group_name,
           (select price from prices where price_type_id = ${pt} and product_id = p.id and valid_from <= ${todayKz()}
             order by valid_from desc limit 1) as base_price
    from products p where p.tenant_id = ${tenantId} and p.active order by p.group_name nulls last, p.name`;
  return { contracts, groups, products, currency: contracts.find((c) => c.price_type_id)?.currency ?? 'KZT' };
}
