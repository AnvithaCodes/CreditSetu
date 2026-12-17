import { useResource } from "./client";
import type { User } from "./client";

type Capability = { id:string; label:string; roles:string[]; scope?:Record<string,string> };
type Matrix = { you:string; profiles:Record<string,{label:string;summary:string}>; capabilities:Capability[] };
const ORDER = ["officer","supervisor","compliance","admin"];

/** Says, in words, which platform role this account has and what it can and cannot do.
 *  Everything shown comes from GET /roles, the same table the server's tests check. */
export default function RoleStrip({user}:{user:User}) {
  const matrix = useResource<Matrix>("/roles");
  const data = matrix.data;
  if (!data) return null;
  const mine = data.profiles[user.role];
  if (!mine) return null;
  const can = data.capabilities.filter(item => item.roles.includes(user.role));
  const cannot = data.capabilities.filter(item => !item.roles.includes(user.role));
  return <aside className="plat-role-strip" aria-label="Your role">
    <p><strong>{user.display_name}</strong> · <span className="plat-role-badge">{mine.label}</span> — {mine.summary}</p>
    <details>
      <summary>What can I do, and what needs another role?</summary>
      <div className="plat-role-grid">
        <div><h3>You can</h3><ul>{can.map(item => <li key={item.id}>{item.label}{item.scope?.[user.role]?` (${item.scope[user.role]})`:""}</li>)}</ul></div>
        <div><h3>Needs another role</h3><ul>{cannot.map(item => <li key={item.id}>{item.label} — {item.roles.filter(r=>ORDER.includes(r)).map(r=>data.profiles[r]?.label??r).join(", ")||data.profiles[item.roles[0]]?.label}</li>)}</ul></div>
      </div>
    </details>
  </aside>;
}
