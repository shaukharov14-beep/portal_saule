import Link from 'next/link';
import type { Sql } from '@/lib/db';

type Step = { title: string; state: 'done' | 'todo' | 'wait' | 'optional'; text: string; href?: string; action?: string };

/**
 * Чек-лист клиента, пока каталог закрыт: что сделать и куда нажать. Каталог открывается, когда договор подписан
 * обеими сторонами и по условиям назначен тип цен.
 */
export async function OnboardingChecklist({ sql, user }: {
  sql: Sql; user: { tenant_id: string; counterparty_id: string; client_role?: string | null };
}) {
  const [p] = await sql`
    select legal_name, bin, legal_address, bank_account, director_name, business, sign_file_id, stamp_file_id
    from counterparty_profiles where counterparty_id = ${user.counterparty_id}`;
  const [d] = await sql`
    select number, kind, status, channel_id from contract_drafts
    where counterparty_id = ${user.counterparty_id} and status <> 'cancelled'
    order by created_at desc limit 1`;
  const [mgr] = await sql`
    select m.full_name, m.phone, m.email from crm_accounts a join profiles m on m.user_id = a.owner_user_id
    where a.counterparty_id = ${user.counterparty_id}`;
  const owner = user.client_role === 'owner';
  const external = d?.kind === 'external';

  const anketa = !!(p?.legal_name && p?.bin && p?.legal_address && p?.bank_account && p?.director_name);
  const business = !!p?.business && Object.keys(p.business).length > 0;
  const seal = !!(p?.sign_file_id && p?.stamp_file_id);
  const contractUrl = d ? `/contract/${encodeURIComponent(d.number)}` : undefined;

  const steps: Step[] = [
    { title: 'Заполните анкету компании', state: anketa ? 'done' : 'todo', href: '/profile', action: anketa ? 'Проверить' : 'Заполнить',
      text: 'Наименование, БИН, адреса, банк и руководитель — из неё составляется договор.' },
    { title: 'Расскажите о бизнесе', state: business ? 'done' : 'todo', href: '/profile/business', action: business ? 'Проверить' : 'Заполнить',
      text: 'Команда, машины, точки и склады — так менеджер подберёт условия работы.' },
    { title: 'Загрузите подпись и печать', state: seal ? 'done' : 'optional', href: '/profile/contract', action: seal ? 'Проверить' : 'Загрузить',
      text: 'Картинки PNG или JPG — их приложат к договору при подписании. Можно и без них.' },
    !d
      ? { title: 'Договор', state: 'wait', text: anketa ? 'Менеджер составит договор по вашей анкете — он появится здесь.' : 'Сначала заполните анкету компании — по ней менеджер составит договор.' }
      : d.status === 'draft'
        ? owner
          ? { title: external ? 'Подтвердите условия сотрудничества' : 'Подпишите договор', state: 'todo', href: contractUrl, action: external ? 'Открыть условия' : 'Открыть договор',
              text: `${external ? 'Условия' : 'Договор'} № ${d.number} готов: прочитайте и ${external ? 'подтвердите' : 'подпишите'}.` }
          : { title: 'Договор подписывает руководитель', state: 'wait', href: contractUrl, action: 'Посмотреть',
              text: `Договор № ${d.number} готов. Подписывает пользователь с ролью «владелец» — руководитель компании.` }
        : d.status === 'client_signed'
          ? { title: 'Договор подписывает фабрика', state: 'wait', href: contractUrl, action: 'Посмотреть', text: `Вы подписали № ${d.number}. Осталась подпись фабрики.` }
          : { title: 'Договор подписан', state: 'done', href: contractUrl, action: 'Посмотреть', text: `Договор № ${d.number} подписан обеими сторонами.` },
    d?.status === 'signed' && !d.channel_id
      ? { title: 'Цены по условиям договора', state: 'wait', text: 'Менеджер назначает цены по условиям договора. После этого откроется каталог.' }
      : { title: 'Цены по условиям договора', state: d?.channel_id ? 'done' : 'wait', text: 'Определяются по условиям договора сразу после подписания.' },
    { title: 'Каталог и заказы', state: 'wait', text: 'Откроются сами, когда все шаги выше выполнены.' },
  ];
  const next = steps.findIndex((s) => s.state === 'todo');

  return (
    <div className="card stack" style={{ gap: 14, maxWidth: 760 }}>
      <div>
        <h1 style={{ marginBottom: 4 }}>Подключение к порталу</h1>
        <p className="muted" style={{ margin: 0 }}>Пройдите шаги по порядку — после подписания договора откроются каталог с вашими ценами и заказы.</p>
      </div>
      <ol className="checklist">
        {steps.map((s, i) => (
          <li key={s.title} className={`checklist-item ${s.state}${i === next ? ' current' : ''}`}>
            <span className="checklist-mark" aria-hidden>{s.state === 'done' ? '✓' : i + 1}</span>
            <div style={{ flex: 1 }}>
              <strong>{s.title}</strong>
              {s.state === 'optional' && <span className="badge" style={{ marginLeft: 6 }}>по желанию</span>}
              {s.state === 'wait' && <span className="badge" style={{ marginLeft: 6 }}>ждём</span>}
              <div className="small muted">{s.text}</div>
            </div>
            {s.href && <Link href={s.href} className={`btn small${i === next ? ' primary' : ''}`}>{s.action}</Link>}
          </li>
        ))}
      </ol>
      {mgr && (
        <p className="small muted" style={{ margin: 0 }}>
          Ваш менеджер: {mgr.full_name}{mgr.phone && `, ${mgr.phone}`}{mgr.email && <>, <a href={`mailto:${mgr.email}`}>{mgr.email}</a></>}
        </p>
      )}
    </div>
  );
}
