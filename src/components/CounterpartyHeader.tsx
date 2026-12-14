import Link from 'next/link';
import { NavTabs } from '@/components/NavLinks';
import { CategoryBadge } from '@/components/Scoring';
import { StageBadge } from '@/components/Sales';
import type { Sql } from '@/lib/db';
import { fmtDate } from '@/lib/money';
import { getWeights, scoreOf, type Biz } from '@/lib/portal/scoring';

export type CardInfo = {
  id: string; name: string; stage: string; territory: string | null; is_client: boolean; source: string;
  guid_1c: string | null; onec_error: string | null; client_since: string | null;
};

export async function cardInfo(sql: Sql, tenantId: string, id: string): Promise<(CardInfo & { business: Biz }) | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [r] = await sql`
    select cp.id, cp.name, cp.source, cp.guid_1c, cp.onec_error, cp.client_since, cp.client_since is not null as is_client,
           coalesce(a.stage, case when cp.client_since is null then 'lead' else 'active' end) as stage, a.territory,
           coalesce(p.business, '{}'::jsonb) as business
    from counterparties cp
    left join crm_accounts a on a.counterparty_id = cp.id
    left join counterparty_profiles p on p.counterparty_id = cp.id
    where cp.id = ${id} and cp.tenant_id = ${tenantId} and not cp.deleted`;
  return (r as never) ?? null;
}

/** Шапка единой карточки дистрибьютора: от кандидата до клиента. Три раздела — CRM, оценка и анкета, документы и доступ. */
export async function CounterpartyHeader({ sql, tenantId, info, aside }: {
  sql: Sql; tenantId: string; info: CardInfo & { business: Biz }; aside?: React.ReactNode;
}) {
  const score = scoreOf(info.business, await getWeights(sql, tenantId));
  const base = `/manager/sales/client/${info.id}`;
  const onec = !info.is_client ? null
    : info.guid_1c ? <span className="badge ok">в 1С</span>
    : info.onec_error ? <span className="badge bad" title={info.onec_error}>1С не создала контрагента</span>
    : <span className="badge warn">ждёт создания в 1С</span>;
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="row">
        <Link href={info.is_client ? '/manager/sales' : '/manager/sales?view=board'} className="small">← Продажи</Link>
      </div>
      <div className="page-head">
        <div>
          <h1>{info.name}</h1>
          <div className="row" style={{ gap: 8 }}>
            <span className={`badge ${info.is_client ? 'accent' : ''}`}>{info.is_client ? 'Клиент' : 'Кандидат'}</span>
            <StageBadge stage={info.stage} />
            {score && <span className="small">балл <strong>{score.total.toLocaleString('ru-RU', { minimumFractionDigits: 1 })}</strong></span>}
            {score && <CategoryBadge cat={score.category} />}
            {onec}
            <span className="muted small">{[info.territory, info.client_since && `клиент с ${fmtDate(info.client_since)}`].filter(Boolean).join(' · ')}</span>
          </div>
        </div>
        {aside}
      </div>
      <NavTabs items={[
        { href: base, label: 'Работа с клиентом' },
        { href: `${base}/profile`, label: 'Оценка и анкета' },
        { href: `/manager/sales/client/${info.id}/documents`, label: 'Документы и доступ' },
      ]} />
    </div>
  );
}
