import { AlertTriangle, CheckCircle2, XCircle } from "lucide-react";
import type { ReactNode } from "react";

export type Status = "approve" | "refer" | "reject";

const CONTENT: Record<Status, { label: string; Icon: typeof CheckCircle2 }> = {
  approve: { label: "Approve", Icon: CheckCircle2 },
  refer: { label: "Refer", Icon: AlertTriangle },
  reject: { label: "Reject", Icon: XCircle },
};

export function Badge({
  status,
  children,
}: {
  status: Status;
  children?: ReactNode;
}) {
  const { label, Icon } = CONTENT[status];
  return (
    <span className={`cs-badge cs-badge--${status}`}>
      <Icon aria-hidden="true" focusable="false" />
      <span>{children ?? label}</span>
    </span>
  );
}
