import { notFound, redirect } from 'next/navigation';
import { contractCancel, contractOriginal, contractSign } from '@/app/actions/contracts';
import { PrintButton } from '@/components/PrintButton';
import { Flash } from '@/components/ui';
import { currentUser } from '@/lib/auth';
import { db } from '@/lib/db';
import { fmtDateTime } from '@/lib/money';
import { CONTRACT_STATUS, imageDataUri, loadDraft } from '@/lib/portal/contracts';

export const metadata = { title: 'Договор — КФ «Сауле»' };

function SignBlock({ title, name, who, at, sign, stamp }: { title: string; name: string; who?: string | null; at?: unknown; sign: string | null; stamp: string | null }) {
  return (
    <div className="sign-block">
      <strong>{title}</strong>
      <div>{name}</div>
      <div className="sign-area">
        {stamp && <img className="stamp" src={stamp} alt="Печать" />}
        {sign && <img className="sign" src={sign} alt="Подпись" />}
        <span className="sign-line">____________________</span>
      </div>
      {at ? <div className="small">Подписано электронно: {who} · {fmtDateTime(at as Date)}</div> : <div className="small" style={{ color: '#888' }}>не подписан</div>}
    </div>
  );
}

/** Договор с портала: просмотр, печать, электронное подписание клиентом (руководитель), затем фабрикой. */
export default async function ContractPage({ params, searchParams }: { params: Promise<{ number: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const [{ number }, sp] = await Promise.all([params, searchParams]);
  const user = await currentUser();
  if (!user) redirect('/login');
  const sql = db();
  const d = await loadDraft(sql, user.tenant_id, decodeURIComponent(number), user.role === 'client' ? user.counterparty_id! : undefined);
  if (!d) notFound();
  const [p] = await sql`select legal_name from counterparty_profiles where counterparty_id = ${d.counterparty_id}`;
  const [f] = await sql`select legal_name from factory_profile where tenant_id = ${user.tenant_id}`;
  const [tenant] = await sql`select name from tenants where id = ${user.tenant_id}`;
  const img = (id: string | null) => imageDataUri(sql, user.tenant_id, id);
  const [cs, cst, fs, fst] = await Promise.all([img(d.client_sign_file_id), img(d.client_stamp_file_id), img(d.factory_sign_file_id), img(d.factory_stamp_file_id)]);
  const st = CONTRACT_STATUS[d.status];
  const isClient = user.role === 'client';
  const canSign = isClient ? d.status === 'draft' && user.client_role === 'owner' : d.status === 'client_signed';
  const back = isClient ? '/profile/contract' : `/manager/sales/client/${d.counterparty_id}/documents`;

  return (
    <div className="spec">
      <div className="no-print" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
        <div className="row">
          <PrintButton />
          <a className="btn" href={back}>← {isClient ? 'Профиль' : d.counterparty_name}</a>
          <span className={`badge ${st.tone}`}>{st.label}</span>
          {d.original_received_at && <span className="badge ok">оригинал получен {fmtDateTime(d.original_received_at)}</span>}
        </div>
        <Flash ok={sp.ok} error={sp.err} />
        {d.status === 'cancelled' && <div className="alert bad">Договор отменён{d.cancel_reason && `: ${d.cancel_reason}`}</div>}
        {isClient && d.status === 'draft' && user.client_role !== 'owner' && (
          <div className="alert warn">Договор подписывает руководитель компании — пользователь с ролью «владелец».</div>
        )}
        {canSign && (
          <form action={contractSign} className="card stack" style={{ gap: 10 }}>
            <input type="hidden" name="number" value={d.number} />
            <strong>Подписать договор{isClient ? '' : ' со стороны фабрики'}</strong>
            <label className="row" style={{ gap: 8, alignItems: 'flex-start' }}>
              <input type="checkbox" name="agree" value="1" required />
              <span className="small">Я прочитал(а) договор № {d.number} и подписываю его от имени {isClient ? (p?.legal_name ?? d.counterparty_name) : (f?.legal_name ?? tenant?.name)}.
                К договору будут приложены {isClient ? 'ваши' : 'фабричные'} подпись и печать из профиля, если загружены; время и подписант фиксируются.</span>
            </label>
            <div><button className="btn primary">Подписать</button></div>
          </form>
        )}
        {!isClient && (d.status === 'draft' || d.status === 'client_signed') && (
          <details className="card">
            <summary>Отменить договор</summary>
            <form action={contractCancel} className="row" style={{ marginTop: 10 }}>
              <input type="hidden" name="number" value={d.number} />
              <input name="comment" placeholder="Причина" required maxLength={500} style={{ flex: 1 }} />
              <button className="btn danger">Отменить</button>
            </form>
          </details>
        )}
        {!isClient && d.status === 'signed' && !d.original_received_at && (
          <form action={contractOriginal}><input type="hidden" name="number" value={d.number} /><button className="btn">Оригинал получен</button></form>
        )}
      </div>

      <div className="contract-body">{d.body}</div>

      <div className="parties" style={{ marginTop: 28 }}>
        <SignBlock title="Поставщик" name={f?.legal_name ?? tenant?.name ?? ''} who={d.factory_signer} at={d.factory_signed_at} sign={fs} stamp={fst} />
        <SignBlock title="Покупатель" name={p?.legal_name ?? d.counterparty_name} who={d.client_signer} at={d.client_signed_at} sign={cs} stamp={cst} />
      </div>
      <p className="small" style={{ color: '#888', marginTop: 16 }}>Договор № {d.number} составлен на портале контрагентов {fmtDateTime(d.created_at)}. Текст зафиксирован при составлении.</p>
    </div>
  );
}
