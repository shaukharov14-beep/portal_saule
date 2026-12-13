import type { Sql } from '../db';
import type { User } from '../auth';
import { PortalError } from './orders';

const UUID_RE = /^[0-9a-f-]{36}$/i;

/** Упаковка товаров (коробок на паллете, объём коробки) и отметка «новинка» — хозяин портал. Поля pal_<id>, vol_<id>, new_<id>. */
export async function savePackaging(sql: Sql, user: User, form: FormData) {
  const rows = new Map<string, { pallet: number | null; vol: string | null }>();
  for (const [k, v] of form.entries()) {
    const m = /^(pal|vol)_(.+)$/.exec(k);
    if (!m || !UUID_RE.test(m[2]) || typeof v !== 'string') continue;
    const raw = v.replace(/\s/g, '').replace(',', '.');
    const row = rows.get(m[2]) ?? { pallet: null, vol: null };
    if (m[1] === 'pal') {
      if (raw && !/^\d{1,5}$/.test(raw)) throw new PortalError(`Коробок на паллете «${v.slice(0, 12)}» — целое число`);
      row.pallet = raw && Number(raw) > 0 ? Number(raw) : null;
    } else {
      if (raw && !/^\d{1,4}(\.\d{1,5})?$/.test(raw)) throw new PortalError(`Объём коробки «${v.slice(0, 12)}» — число в м³, например 0.024`);
      row.vol = raw && Number(raw) > 0 ? raw : null;
    }
    rows.set(m[2], row);
  }
  if (rows.size === 0) return;
  await sql.begin(async (tx) => {
    for (const [id, r] of rows) {
      await tx`update products set boxes_per_pallet = ${r.pallet}, box_volume_m3 = ${r.vol}, is_new = ${form.has(`new_${id}`)}
               where id = ${id} and tenant_id = ${user.tenant_id}`;
    }
  });
}
