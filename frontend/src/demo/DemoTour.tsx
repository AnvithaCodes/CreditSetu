import { createContext, Fragment, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { dismissApiFailure } from "../lib/apiErrors";
import { getDemoStatus, probeApi, subscribeDemoStatus, type DemoStatus } from "./offline";
import { DemoDataBadge, DemoModeBanner, WakingScreen } from "./DeploymentStatus";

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

  // Resilient mode: one start-up check (src/demo/offline.ts). When the app had to wait for a
  // slow server, or switched to the recorded demo data, the routes remount and fetch again; the
  // reads that failed meanwhile no longer matter, so their error toast goes too.
  useEffect(() => {
    void probeApi().then((s) => {
      if (s.fixtures || s.wakingSince !== null) {
        dismissApiFailure();
        setDataKey((k) => k + 1);
      }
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
      {status.fixtures ? <DemoDataBadge recordedAt={status.recordedAt} /> : null}
      {running ? null : <DemoModeBanner status={status} />}
      {status.api === "waking" && status.wakingSince !== null ? <WakingScreen since={status.wakingSince} /> : null}
      {running ? (
        <Suspense fallback={null}>
          <TourRunner onExit={stop} />
        </Suspense>
      ) : null}
    </Ctx.Provider>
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
