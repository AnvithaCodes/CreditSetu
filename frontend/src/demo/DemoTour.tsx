import { createContext, Fragment, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { FastForward, NotebookText, Pause, Play, RotateCcw, SkipBack, WifiOff, X } from "lucide-react";
import { api } from "../api";
import { personaFor, useAuth, type DemoPersona } from "../auth";
import { Button } from "../components/ui";
import { useReducedMotionSafe, useTabVisible } from "../motion";
import { beatsDue, captionAt, IDLE, progress, reduce, spotlightAt, type TourEvent } from "./engine";
import { getDemoStatus, probeApi, subscribeDemoStatus, type DemoStatus } from "./offline";
import { DEMO_SCRIPT, WHATIF_MOVE, type DemoAction } from "./script";

/** The neutral route the tour passes through when it changes persona (no role guard). */
export const STAGE = "/demo";
const TICK_MS = 100;
const OVERRIDE_REASON = "Branch visit confirmed steady sales; too close to call, approving with a smaller first loan.";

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

/** Test and rehearsal hook: localStorage creditsetu-tour-speed (e.g. "10") runs the tour faster. */
function speed(): number {
  try {
    const v = Number(localStorage.getItem("creditsetu-tour-speed"));
    return Number.isFinite(v) && v > 0 ? v : 1;
  } catch {
    return 1;
  }
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

function clickButton(scope: string, label: RegExp): boolean {
  const button = [...document.querySelectorAll<HTMLButtonElement>(`${scope} button`)].find((b) => label.test(b.textContent ?? ""));
  button?.click();
  return !!button;
}

async function waitFor<T>(find: () => T | null, timeoutMs = 6000): Promise<T | null> {
  const t0 = performance.now();
  for (;;) {
    const found = find();
    if (found) return found;
    if (performance.now() - t0 > timeoutMs) return null;
    await new Promise((r) => setTimeout(r, 120));
  }
}

/**
 * The 90-second demo. Signs in as each step's persona, opens its route, puts a spotlight on
 * the element the step is about and shows the caption; beats fire small actions (play the
 * theater, move the what-if, verify the passport, open an override that is never submitted,
 * replay the fairness rule). Pause (Space), skip (→), back (←), restart (R), notes (N), exit
 * (Esc). Time only runs while the step's page is ready, the tour is not paused and the tab is
 * visible. On exit the previous session comes back.
 */
export function DemoTourProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer((s: typeof IDLE, e: TourEvent) => reduce(s, e, DEMO_SCRIPT), IDLE);
  const status = useDemoStatus();
  const [dataKey, setDataKey] = useState(0);
  const navigate = useNavigate();
  const { session, demoLogin, logout } = useAuth();
  /** Who was signed in before the tour: a demo persona (restored on exit), a real account
   *  ("account": the tour signs in as demo users, so that one has to sign in again), or none. */
  const saved = useRef<DemoPersona | "account" | null>(null);
  const [ready, setReady] = useState(false);
  const [target, setTarget] = useState<DOMRect | null>(null);
  const [closing, setClosing] = useState(false);
  const simStarted = useRef(false);
  const [fired, setFired] = useState<string[]>([]);
  const lastElapsed = useRef(-1);
  const visible = useTabVisible();
  const step = DEMO_SCRIPT[state.index];

  // Resilient mode: one health probe; offline switches /api/* to the recorded fixtures.
  useEffect(() => {
    void probeApi().then((s) => {
      if (s.fixtures) setDataKey((k) => k + 1);
    });
  }, []);

  const start = useCallback(() => {
    if (state.running) return;
    saved.current = session ? (session.demo ?? "account") : null;
    setFired([]);
    dispatch({ type: "start" });
  }, [state.running, session]);

  // ?tour=1 (the QR code) starts the demo on arrival.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("tour") === "1") start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const exit = useCallback(() => {
    if (simStarted.current) void api.simStop().catch(() => undefined);
    simStarted.current = false;
    dispatch({ type: "exit" });
    setTarget(null);
    setClosing(false);
    const previous = saved.current;
    if (previous && previous !== "account") {
      void demoLogin(previous).then(() => navigate("/", { replace: true }), () => navigate("/", { replace: true }));
    } else {
      void logout().then(() => navigate(previous === "account" ? "/login" : "/", { replace: true }));
    }
  }, [demoLogin, logout, navigate]);

  // Enter a step. When the persona changes, the tour first leaves for the neutral /demo stage
  // (no role guard), switches persona there, then opens the step's route. A role-gated page is
  // never rendered under the wrong persona, so no guard redirect can race the tour.
  const location = useLocation();
  const [phase, setPhase] = useState<"idle" | "leave" | "persona" | "go">("idle");
  const navigated = useRef(-1);
  // Each step plays as the seeded demo user of its role (a real "Try demo" sign-in).
  const matches = step.role === null ? !session : session?.demo === personaFor(step.role);

  useEffect(() => {
    if (!state.running) {
      setPhase("idle");
      return;
    }
    navigated.current = -1;
    setReady(false);
    setTarget(null);
    lastElapsed.current = -1;
    setClosing(step.id === "close");
    if (simStarted.current && step.id !== "officer-feed") {
      void api.simStop().catch(() => undefined);
      simStarted.current = false;
    }
    try {
      sessionStorage.removeItem("creditsetu-greet"); // never greet mid-demo
      if (step.id === "theater") {
        for (const k of Object.keys(sessionStorage)) if (k.startsWith("creditsetu-theater-")) sessionStorage.removeItem(k);
      }
    } catch {
      /* storage blocked: the theater may show its still frame */
    }
    if (matches) setPhase("go");
    else if (window.location.pathname === STAGE) setPhase("persona");
    else {
      setPhase("leave");
      navigate(STAGE);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.running, state.index]);

  useEffect(() => {
    if (phase === "leave" && location.pathname === STAGE) setPhase("persona");
  }, [phase, location.pathname]);

  useEffect(() => {
    if (phase !== "persona") return;
    if (matches) {
      setPhase("go");
      return;
    }
    if (step.role === null) void logout();
    else demoLogin(personaFor(step.role)).catch(() => exit());   // demo sign-in off or not seeded
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, matches]);

  useEffect(() => {
    // `matches` as well: in the commit where the step changes, `phase` may still read the
    // previous step's "go".
    if (phase !== "go" || !matches || navigated.current === state.index) return;
    navigated.current = state.index;
    let alive = true;
    if (step.id !== "close") navigate(step.route);
    const first = step.beats.find((b) => b.spotlight)?.spotlight;
    const path = step.route.split("?")[0];
    void waitFor(() => {
      if (step.id !== "close" && window.location.pathname !== path) return null;
      return first ? document.querySelector(first) : document.body;
    }, 10_000).then(() => {
      if (alive) setReady(true);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, state.index, matches]);

  // The clock.
  useEffect(() => {
    if (!state.running || state.paused || state.done || !ready || !visible) return;
    const k = speed();
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      dispatch({ type: "tick", dt: (now - last) * k });
      last = now;
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [state.running, state.paused, state.done, ready, visible, state.index]);

  // Beats: actions fire once as time passes them.
  useEffect(() => {
    if (!state.running || !ready) return;
    const due = beatsDue(step, lastElapsed.current, state.elapsed);
    lastElapsed.current = state.elapsed;
    for (const beat of due) if (beat.action) void run(beat.action);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.elapsed, ready, state.running]);

  async function run(action: DemoAction) {
    setFired((f) => [...f, action]);
    switch (action) {
      case "replay-theater":
        return; // handled on entry (the theater reads its played flag when it mounts)
      case "move-whatif": {
        const input = await waitFor(() => document.querySelector<HTMLInputElement>(`#improve-${WHATIF_MOVE.feature}`));
        if (!input) return;
        const min = Number(input.min);
        const max = Number(input.max);
        setNativeValue(input, String(min + Math.round(WHATIF_MOVE.fraction * 100) * ((max - min) / 100)));
        return;
      }
      case "verify-passport":
        clickButton(".cs-passport__verify", /Check this code/);
        return;
      case "open-override": {
        if (!clickButton(".cs-case__override", /^Approve$/)) return;
        const reason = await waitFor(() => document.querySelector<HTMLTextAreaElement>("#override-reason"));
        if (reason) setNativeValue(reason, OVERRIDE_REASON);
        return;
      }
      case "close-override":
        clickButton(".cs-dialog", /^Cancel$/);
        return;
      case "replay-rule":
        clickButton(".cs-replay", /Replay the rule/);
        return;
      case "simulate":
        if (getDemoStatus().api === "online" && !getDemoStatus().readOnly) {
          try {
            await api.simStart();
            simStarted.current = true;
          } catch {
            /* LIVE_SIM off or already running: the feed shows what is there */
          }
        }
        return;
    }
  }

  // Spotlight: follow the current target while it moves (scroll, layout).
  const spot = state.running ? spotlightAt(step, state.elapsed) : null;
  useEffect(() => {
    if (!state.running || !ready || !spot) {
      setTarget(null);
      return;
    }
    let alive = true;
    let el: Element | null = null;
    let frame = 0;
    void waitFor(() => document.querySelector(spot)).then((found) => {
      if (!alive || !found) return;
      el = found;
      // Bring the target just under the top bar (the caption bar sits at the bottom).
      const r0 = el.getBoundingClientRect();
      const roomTop = 80;
      const roomBottom = (document.querySelector(".cs-demotour__bar")?.getBoundingClientRect().height ?? 160) + 32;
      if (r0.top < roomTop || r0.bottom > window.innerHeight - roomBottom) window.scrollBy({ top: r0.top - roomTop, behavior: "auto" });
      const follow = () => {
        if (!alive || !el) return;
        const r = el.getBoundingClientRect();
        setTarget((prev) => (prev && Math.abs(prev.x - r.x) < 0.5 && Math.abs(prev.y - r.y) < 0.5 && Math.abs(prev.width - r.width) < 0.5 && Math.abs(prev.height - r.height) < 0.5 ? prev : r));
        frame = window.setTimeout(follow, 250);
      };
      follow();
    });
    return () => {
      alive = false;
      clearTimeout(frame);
    };
  }, [spot, ready, state.running]);

  // Keys (captured before the page's own shortcuts while the tour runs).
  useEffect(() => {
    if (!state.running) return;
    function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || e.metaKey || e.ctrlKey || e.altKey) return;
      const map: Record<string, TourEvent | "exit"> = {
        n: { type: "toggle-notes" },
        N: { type: "toggle-notes" },
        " ": { type: "toggle-pause" },
        ArrowRight: { type: "skip" },
        ArrowLeft: { type: "back" },
        r: { type: "restart" },
        R: { type: "restart" },
        Escape: "exit",
      };
      const hit = map[e.key];
      if (!hit) return;
      e.preventDefault();
      e.stopPropagation();
      if (hit === "exit") exit();
      else dispatch(hit);
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [state.running, exit]);

  const value = useMemo(() => ({ start, running: state.running, status, dataKey }), [start, state.running, status, dataKey]);
  return (
    <Ctx.Provider value={value}>
      <Fragment key={dataKey}>{children}</Fragment>
      {status.fixtures ? <OfflineBadge recordedAt={status.recordedAt} /> : null}
      {state.running ? (
        <TourOverlay
          index={state.index}
          caption={captionAt(step, state.elapsed)}
          paused={state.paused}
          notes={state.notes}
          done={state.done}
          closing={closing}
          ready={ready}
          target={closing ? null : target}
          progressValue={progress(state, DEMO_SCRIPT)}
          stepProgress={state.elapsed / step.duration}
          onEvent={(e) => {
            if (e.type === "restart") setFired([]);
            dispatch(e);
          }}
          fired={fired}
          onExit={exit}
        />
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

function TourOverlay({
  index,
  caption,
  paused,
  notes,
  done,
  closing,
  ready,
  target,
  progressValue,
  stepProgress,
  onEvent,
  onExit,
  fired,
}: {
  index: number;
  caption: string;
  paused: boolean;
  notes: boolean;
  done: boolean;
  closing: boolean;
  ready: boolean;
  target: DOMRect | null;
  progressValue: number;
  stepProgress: number;
  onEvent: (e: TourEvent) => void;
  onExit: () => void;
  /** Beat actions fired so far (data-fired, for rehearsal and tests). */
  fired: string[];
}) {
  const step = DEMO_SCRIPT[index];
  const reduced = useReducedMotionSafe();
  const PAD = 10;
  return (
    <div className="cs-demotour" data-step={step.id} data-paused={paused ? "true" : "false"} data-ready={ready ? "true" : "false"} data-reduced={reduced ? "true" : "false"} data-fired={fired.join(",")}>
      {target ? (
        <div
          className="cs-demotour__hole"
          aria-hidden="true"
          style={{
            width: target.width + PAD * 2,
            height: target.height + PAD * 2,
            transform: `translate(${target.x - PAD}px, ${target.y - PAD}px)`,
          }}
        />
      ) : (
        <div className="cs-demotour__dim" aria-hidden="true" />
      )}

      {closing ? (
        <section className="cs-demotour__close" role="dialog" aria-modal="false" aria-labelledby="tour-close-title">
          <p className="cs-eyebrow">The 90-second demo</p>
          <h2 id="tour-close-title" className="cs-demotour__close-title">
            CreditSetu
          </h2>
          <p className="cs-demotour__close-text">{caption}</p>
          <div className="cs-row">
            <Button onClick={() => onEvent({ type: "restart" })}>
              <RotateCcw aria-hidden="true" focusable="false" size={16} /> Watch again
            </Button>
            <Button variant="secondary" onClick={onExit}>
              Explore on your own
            </Button>
          </div>
        </section>
      ) : null}

      {notes ? (
        <aside className="cs-demotour__notes" aria-label="Speaker notes">
          <p className="cs-demotour__notes-head">
            <NotebookText aria-hidden="true" focusable="false" size={14} /> Speaker notes · {step.title}
          </p>
          <p className="cs-demotour__notes-text">{step.notes}</p>
        </aside>
      ) : null}

      <div className="cs-demotour__bar" role="region" aria-label="Demo controls">
        <div className="cs-demotour__meta">
          <span className="cs-demotour__step">
            {index + 1} / {DEMO_SCRIPT.length} · {step.title}
          </span>
          <span className="cs-demotour__track" aria-hidden="true">
            {DEMO_SCRIPT.map((s, i) => (
              <span key={s.id} className="cs-demotour__seg" style={{ flexGrow: s.duration }}>
                <span className="cs-demotour__fill" style={{ transform: `scaleX(${i < index ? 1 : i > index ? 0 : Math.min(1, stepProgress)})` }} />
              </span>
            ))}
          </span>
          <span className="cs-sr-only">{Math.round(progressValue * 100)} percent of the demo</span>
        </div>
        <p className="cs-demotour__caption" aria-live="polite">
          {caption}
        </p>
        <div className="cs-demotour__controls">
          <Button variant="ghost" size="sm" onClick={() => onEvent({ type: "back" })} disabled={index === 0} aria-label="Previous step">
            <SkipBack aria-hidden="true" focusable="false" size={16} />
          </Button>
          <Button variant="secondary" size="sm" onClick={() => onEvent({ type: "toggle-pause" })} disabled={done} aria-label={paused ? "Resume the demo" : "Pause the demo"}>
            {paused ? <Play aria-hidden="true" focusable="false" size={16} /> : <Pause aria-hidden="true" focusable="false" size={16} />}
            {paused ? "Resume" : "Pause"}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => onEvent({ type: "skip" })} disabled={done} aria-label="Skip to the next step">
            <FastForward aria-hidden="true" focusable="false" size={16} />
            Skip
          </Button>
          <Button variant="ghost" size="sm" onClick={() => onEvent({ type: "restart" })} aria-label="Restart the demo">
            <RotateCcw aria-hidden="true" focusable="false" size={16} />
          </Button>
          <Button variant="ghost" size="sm" onClick={() => onEvent({ type: "toggle-notes" })} aria-pressed={notes} aria-label="Speaker notes (N)">
            <NotebookText aria-hidden="true" focusable="false" size={16} />
            <kbd className="cs-kbd">N</kbd>
          </Button>
          <Button variant="ghost" size="sm" onClick={onExit} aria-label="Exit the demo">
            <X aria-hidden="true" focusable="false" size={16} />
          </Button>
        </div>
      </div>
    </div>
  );
}

/** /demo: the tour's backstage between personas (a blank page with the next step's title). */
export function DemoStage() {
  return (
    <main className="cs-demostage" id="main">
      <p className="cs-demostage__text" role="status">
        Next step…
      </p>
    </main>
  );
}
