import type { LiveStatus } from "../../motion";

const LIVE_TEXT: Record<LiveStatus, string> = {
  live: "Live",
  connecting: "Connecting…",
  polling: "Updating every 5 s",
  offline: "Offline · showing the last update",
};

/**
 * Where the numbers come from right now (SSE, reconnecting, polling, offline).
 * Deliberately not a live region: it would re-announce "Connecting… Live" every 300s.
 */
export function LiveBadge({ status }: { status: LiveStatus }) {
  return (
    <span className={`cs-live cs-live--${status}`} data-live={status} title="Data connection">
      <span className="cs-live__dot" aria-hidden="true" />
      {LIVE_TEXT[status]}
    </span>
  );
}
