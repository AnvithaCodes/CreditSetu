import { Card, Pill } from "../components/ui";
import type { Role } from "../auth";
import { ROLE_LABEL, type NavItem } from "../navigation";

/** Route shell for every role page. Content lands inside the Card later. */
export function RolePage({ role, item }: { role: Role; item: NavItem }) {
  return (
    <div className="cs-role-page">
      <header className="cs-role-page__head">
        <p className="cs-eyebrow">
          {ROLE_LABEL[role]} · {item.label}
        </p>
        <h1>{item.label}</h1>
        <p className="cs-lede">{item.description}</p>
        <div className="cs-row">
          <Pill>{ROLE_LABEL[role]}</Pill>
          {item.readOnly ? <Pill>Read only</Pill> : null}
          <Pill>Synthetic data</Pill>
        </div>
      </header>

      <Card>
        <h2>Ready for content</h2>
        <p className="cs-role-page__note">
          The shell, role access and route are wired. This screen keeps the same header, demo strip
          and accessibility controls as every other page in the {ROLE_LABEL[role].toLowerCase()}{" "}
          workspace.
        </p>
      </Card>
    </div>
  );
}
