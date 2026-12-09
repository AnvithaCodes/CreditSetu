import { createContext, Fragment, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { WifiOff } from "lucide-react";
import { getDemoStatus, probeApi, subscribeDemoStatus, type DemoStatus } from "./offline";

/** The neutral route the tour passes through when it changes persona (no role guard). */
export const STAGE = "/demo";

interface DemoCtx {
  start: () => void;
  running: boolean;
  status: DemoStatus;
  /** Bumped when the app switches to offline demo data, so routes remount and refetch. */
  dataKey: number;
}

const Ctx = createContext<DemoCtx | null>(null);

/** Safe outside the provider (the prerendered landing): a no-op tour, online status. */
export function useDemo(): DemoCtx {
  return (
    useContext(Ctx) ?? {
      start: () => undefined,
      running: false,
      status: getDemoStatus(),
      dataKey: 0,
    }
  );
}

export function useDemoStatus(): DemoStatus {
  return useSyncExternalStore(subscribeDemoStatus, getDemoStatus, getDemoStatus);
}

/** The tour (script, engine, overlay) is its own chunk, fetched when a tour starts. */
const TourRunner = lazy(() => import("./TourRunner"));

/**
 * The 90-second demo tour's host: offline-fixture status, the remount key and `start()`. The
 * tour itself lives in TourRunner.tsx and loads on the first start (or ?tour=1).
 */
export function DemoTourProvider({ children }: { children: ReactNode }) {
  const status = useDemoStatus();
  const [dataKey, setDataKey] = useState(0);
  const [running, setRunning] = useState(false);

  // Resilient mode: one health probe; offline switches /api/* to the recorded fixtures.
  useEffect(() => {
    void probeApi().then((s) => {
      if (s.fixtures) setDataKey((k) => k + 1);
    });
  }, []);

  const start = useCallback(() => setRunning(true), []);
  const stop = useCallback(() => setRunning(false), []);

  // ?tour=1 (the QR code) starts the demo on arrival.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("tour") === "1") start();
  }, [start]);

  const value = useMemo(() => ({ start, running, status, dataKey }), [start, running, status, dataKey]);
  return (
    <Ctx.Provider value={value}>
      <Fragment key={dataKey}>{children}</Fragment>
      {status.fixtures ? <OfflineBadge recordedAt={status.recordedAt} /> : null}
      {running ? (
        <Suspense fallback={null}>
          <TourRunner onExit={stop} />
        </Suspense>
      ) : null}
    </Ctx.Provider>
  );
}

function OfflineBadge({ recordedAt }: { recordedAt: string | null }) {
  return (
    <p className="cs-offline" role="status" data-offline="true">
      <WifiOff aria-hidden="true" focusable="false" size={14} />
      Offline demo data
      {recordedAt ? <span className="cs-offline__when"> · recorded {recordedAt.slice(0, 10)}</span> : null}
    </p>
  );
}

export function DemoStage() {
  return (
    <main className="cs-demostage" id="main">
      <p className="cs-demostage__text" role="status">
        Next step…
      </p>
    </main>
  );
}
