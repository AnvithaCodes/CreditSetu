import { useEffect, useRef, useState } from "react";
import { Database, Info, X } from "lucide-react";
import { SetuMark } from "../design/logo";
import { useTheme } from "../theme";
import { Button } from "../components/ui";
import { WAKE_LIMIT_MS, retryNow, switchToDemoData, type DemoStatus } from "./offline";

/* ------------------------------------------------------------------------------------------
 * What the deployment is, said on screen:
 *   - WakingScreen: the API is slow to answer (a free server waking up). Up to a minute, with
 *     "Try again now" and "Use demo data now".
 *   - DemoDataBadge: the app runs on the bundled, recorded demo data (the server was not reached).
 *   - DemoModeBanner: the public demo is read-only by design; the sandbox keeps changes only until
 *     the server restarts. Fixed at the bottom, so it never shifts the page (CLS).
 * ---------------------------------------------------------------------------------------- */

export function WakingScreen({ since }: { since: number }) {
  const { theme } = useTheme();
  const [now, setNow] = useState(() => Date.now());
  const panelRef = useRef<HTMLDivElement>(null);
  const firstRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Focus stays in the panel while it is up: the page behind it is waiting too.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    firstRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || !panelRef.current) return;
      const buttons = Array.from(panelRef.current.querySelectorAll<HTMLElement>("button"));
      const [first, last] = [buttons[0], buttons[buttons.length - 1]];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      previous?.focus();
    };
  }, []);

  const limitS = Math.round(WAKE_LIMIT_MS / 1000);
  const elapsedS = Math.min(limitS, Math.max(0, Math.round((now - since) / 1000)));
  return (
    <div className="cs-waking" data-waking="true">
      <div className="cs-waking__panel" ref={panelRef} role="dialog" aria-modal="true" aria-labelledby="cs-waking-title"
        aria-describedby="cs-waking-text">
        <SetuMark size={48} variant={theme === "night" ? "dark" : "light"} title="CreditSetu" />
        <h2 id="cs-waking-title" className="cs-waking__title">
          Waking the server (up to a minute)
        </h2>
        <p id="cs-waking-text" className="cs-waking__text">
          This free demo server sleeps when nobody has used it for a while, and it is starting up now. The page carries on by
          itself as soon as it answers.
        </p>
        <div className="cs-waking__progress" role="progressbar" aria-label="Waiting for the server" aria-valuemin={0}
          aria-valuemax={limitS} aria-valuenow={elapsedS} aria-valuetext={`${elapsedS} of ${limitS} seconds`}>
          <span className="cs-waking__bar" style={{ transform: `scaleX(${elapsedS / limitS})` }} />
        </div>
        <p className="cs-waking__elapsed" aria-hidden="true">
          {elapsedS} s
        </p>
        <div className="cs-waking__actions">
          <Button ref={firstRef} onClick={retryNow}>
            Try again now
          </Button>
          <Button variant="secondary" onClick={switchToDemoData}>
            Use demo data now
          </Button>
        </div>
        <p className="cs-waking__note">
          Demo data is a recording of this same demo. It is read-only, and after a minute the app switches to it by itself.
        </p>
      </div>
    </div>
  );
}

export function DemoDataBadge({ recordedAt }: { recordedAt: string | null }) {
  return (
    <p className="cs-offline cs-offline--floating" role="status" data-offline="true"
      title="The server could not be reached, so the app shows recorded demo data. Changes are not saved.">
      <Database aria-hidden="true" focusable="false" size={14} />
      Demo data
      {recordedAt ? <span className="cs-offline__when"> · recorded {recordedAt.slice(0, 10)}</span> : null}
    </p>
  );
}

const DISMISSED_KEY = "creditsetu-mode-banner";

export function DemoModeBanner({ status }: { status: DemoStatus }) {
  const mode = status.api === "online" && status.demoMode ? (status.readOnly ? "read-only" : "sandbox") : null;
  const [dismissed, setDismissed] = useState(() => {
    try {
      return sessionStorage.getItem(DISMISSED_KEY);
    } catch {
      return null;
    }
  });
  if (!mode || dismissed === mode) return null;
  const dismiss = () => {
    try {
      sessionStorage.setItem(DISMISSED_KEY, mode);
    } catch {
      /* private mode: dismissed for this page only */
    }
    setDismissed(mode);
  };
  return (
    <aside className="cs-modebanner" data-demo-banner={mode} aria-label={mode === "read-only" ? "Public demo" : "Sandbox"}>
      <Info aria-hidden="true" focusable="false" size={18} className="cs-modebanner__icon" />
      {mode === "read-only" ? (
        <p className="cs-modebanner__text">
          <strong>Public demo, read-only by design.</strong> Explore every screen; changes are not saved, so every visitor
          sees the same demo.
        </p>
      ) : (
        <p className="cs-modebanner__text">
          <strong>Sandbox.</strong> Changes are saved until the server restarts, which brings the demo data back.
        </p>
      )}
      <button type="button" className="cs-modebanner__close" onClick={dismiss} aria-label="Dismiss">
        <X aria-hidden="true" focusable="false" size={16} />
      </button>
    </aside>
  );
}
