import type { ReactNode } from "react";

export function Pill({ children }: { children: ReactNode }) {
  return <span className="cs-pill">{children}</span>;
}
