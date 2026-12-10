import { setUserActive } from '@/app/actions/manager';
import { CLIENT_ROLE, ROLE } from '@/lib/labels';
import { fmtDateTime } from '@/lib/money';

type Row = { user_id: string; full_name: string; position?: string | null; email: string | null; phone: string | null; role: string; client_role: string | null; active: boolean; last_seen: Date | null };

export function UsersTable({ users, back, canEdit, selfId }: { users: Row[]; back: string; canEdit: boolean; selfId: string }) {
  if (users.length === 0) return <div className="empty">Пользователей пока нет.</div>;
  return (
    <div className="table-wrap"><table className="data">
      <thead><tr><th>Пользователь</th><th>Роль</th><th className="hide-sm">Последний вход</th><th /></tr></thead>
      <tbody>
        {users.map((u) => (
          <tr key={u.user_id} style={u.active ? undefined : { opacity: .55 }}>
            <td>{u.full_name}{u.position && <span className="muted small"> · {u.position}</span>}<div className="small muted">{u.email}{u.phone && ` · ${u.phone}`}</div></td>
            <td>{u.client_role ? CLIENT_ROLE[u.client_role] : ROLE[u.role]}{!u.active && <> <span className="badge">отключён</span></>}</td>
            <td className="hide-sm small muted">{u.last_seen ? fmtDateTime(u.last_seen) : 'не входил'}</td>
            <td className="num">
              {canEdit && u.user_id !== selfId && (
                <form action={setUserActive}>
                  <input type="hidden" name="user_id" value={u.user_id} />
                  <input type="hidden" name="active" value={u.active ? '0' : '1'} />
                  <input type="hidden" name="back" value={back} />
                  <button className={`btn small ${u.active ? 'danger' : ''}`}>{u.active ? 'Отключить' : 'Включить'}</button>
                </form>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table></div>
  );
}
