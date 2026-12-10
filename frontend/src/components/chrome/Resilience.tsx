import { Component, Fragment, useEffect, useState, useSyncExternalStore, type ErrorInfo, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { AlertTriangle, RotateCcw, WifiOff } from "lucide-react";
import { useAuth } from "../../auth";
import { roleHome } from "../../navigation";
import { dismissApiFailure, getApiFailure, getRetryEpoch, retryAll, subscribeApiFailures } from "../../lib/apiErrors";
import { AnimatePresence } from "../../motion";
import { isNativeApp } from "../../lib/platform";
import { getDemoStatus, subscribeDemoStatus } from "../../demo/offline";
import { Button, EmptyState, Toast } from "../ui";

/* ------------------------------------------------------------------------------------------
 * Resilience: a per-route error boundary, the 404 page, a banner while the browser is
 * offline, and one toast (with Retry) when a read from the API fails.
 * ---------------------------------------------------------------------------------------- */

interface BoundaryState {
  error: Error | null;
}

/** Catches a render error (or a route chunk that failed to load after a redeploy) in one route. */
export class RouteErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("route error", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const chunk = /Loading chunk|dynamically imported module|Importing a module script failed/i.test(error.message);
    return (
      <div className="cs-page cs-route-error" role="alert">
        <EmptyState
          icon={<AlertTriangle aria-hidden="true" focusable="false" />}
          title={chunk ? "A newer version is available" : "This page hit a problem"}
          description={
            chunk
              ? "Part of the app was updated while this page was open. Reload to get the new version."
              : "Nothing you entered was lost. Try again, or go back to your home page."
          }
          action={
            <div className="cs-row">
              <Button onClick={() => (chunk ? window.location.reload() : this.setState({ error: null }))}>
                <RotateCcw aria-hidden="true" focusable="false" size={16} />
                {chunk ? "Reload" : "Try again"}
              </Button>
              <a className="cs-btn cs-btn--secondary" href="/">
                Go home
              </a>
            </div>
          }
        />
      </div>
    );
  }
}

/** Every route gets its own boundary, reset when the route changes. */
export function RouteBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return <RouteErrorBoundary key={pathname}>{children}</RouteErrorBoundary>;
}

export function NotFoundPage() {
  const { session } = useAuth();
  const { pathname } = useLocation();
  const home = session ? roleHome(session.role) : "/";
  return (
    <div className="cs-page cs-notfound">
      <h1 className="cs-sr-only">Page not found</h1>
      <EmptyState
        icon={<AlertTriangle aria-hidden="true" focusable="false" />}
        title="Page not found"
        description={`There is no page at ${pathname}. It may have moved, or the link is mistyped.`}
        action={
          <Link className="cs-btn cs-btn--primary" to={home}>
            {session ? "Go to your home" : "Go to the start"}
          </Link>
        }
      />
    </div>
  );
}

function useOnline(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  useEffect(() => {
    // The Android app asks the OS (@capacitor/network): the WebView's navigator.onLine can lag.
    if (isNativeApp()) {
      let stop: (() => void) | null = null;
      let live = true;
      void import("@capacitor/network")
        .then(async ({ Network }) => {
          const first = await Network.getStatus();
          if (live) setOnline(first.connected);
          const handle = await Network.addListener("networkStatusChange", (s) => setOnline(s.connected));
          if (live) stop = () => void handle.remove();
          else void handle.remove();
        })
        .catch(() => undefined);
      return () => {
        live = false;
        stop?.();
      };
    }
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  return online;
}

/** Shown while the device has no network. With the bundled demo data in use it says so. */
export function OfflineBanner() {
  const online = useOnline();
  const demo = useSyncExternalStore(subscribeDemoStatus, getDemoStatus, getDemoStatus);
  if (online) return null;
  return (
    <p className="cs-netbanner" role="status" data-network="offline">
      <WifiOff aria-hidden="true" focusable="false" size={16} />
      {demo.fixtures
        ? "You are offline. Showing the bundled demo data; changes are not saved."
        : "You are offline. What is on screen stays; nothing new loads or is sent until you are back."}
    </p>
  );
}

/** One toast for the latest failed read, with Retry (reloads the current page's data). */
export function ApiErrorToast() {
  const failure = useSyncExternalStore(subscribeApiFailures, getApiFailure, getApiFailure);
  useEffect(() => {
    if (!failure) return;
    const timer = setTimeout(dismissApiFailure, 12_000);
    return () => clearTimeout(timer);
  }, [failure]);
  return (
    <div className="cs-apitoast">
      <AnimatePresence>
        {failure ? (
          <Toast key={failure.id} tone="reject" title="The server did not answer" onDismiss={dismissApiFailure}>
            <span className="cs-apitoast__what">
              {failure.method} {failure.path} · {failure.status ? failure.message : "no connection"}
            </span>
            <button type="button" className="cs-undo__btn" onClick={retryAll} data-api-retry="true">
              <RotateCcw aria-hidden="true" focusable="false" size={14} />
              Retry
            </button>
          </Toast>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

/** Remounts its children when Retry is pressed, so every page reads its data again. */
export function RetryScope({ children }: { children: ReactNode }) {
  const epoch = useSyncExternalStore(subscribeApiFailures, getRetryEpoch, getRetryEpoch);
  return <Fragment key={epoch}>{children}</Fragment>;
}
