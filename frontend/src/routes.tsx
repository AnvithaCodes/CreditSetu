import { lazy, Suspense, type ComponentType, type ReactNode } from "react";
import { RouteBoundary } from "./components/chrome/Resilience";

/**
 * Route code-splitting. Only the public landing is in the entry chunk (it is the first paint,
 * LCP, and prerendered). Sign-in and signed-in pages load on demand; the landing warms /login
 * when the page is idle. Warm the result route on navigation
 * intent, so the shared gauge can transition without loading unrelated workspaces.
 */
/* The Android build (VITE_NATIVE=1) is for applicants: the staff, research and design pages are
 * left out of its bundle (Vite folds the condition, Rollup drops the unused import()). */
const NATIVE = import.meta.env.VITE_NATIVE === "1";
const webOnly = (): Promise<never> => Promise.reject(new Error("This page is on the CreditSetu website, not in the app"));

const LOADERS = {
  AppShell: () => import("./components/chrome/AppShell"),
  LoginPage: () => import("./pages/LoginPage"),
  ApplicantWelcome: () => import("./pages/ApplicantWelcome"),
  RegisterPage: () => import("./pages/RegisterPage"),
  ForgotPasswordPage: () => import("./pages/ForgotPasswordPage"),
  StaffPage: NATIVE ? webOnly : () => import("./pages/StaffPage"),
  ApplicantHome: () => import("./pages/ApplicantHome"),
  ResultPage: () => import("./pages/ResultPage"),
  PassportPage: () => import("./pages/PassportPage"),
  VerifyPage: () => import("./pages/VerifyPage"),
  ImprovePage: () => import("./pages/ImprovePage"),
  ConsentPage: () => import("./pages/ConsentPage"),
  HelpPage: () => import("./pages/HelpPage"),
  TrackingPage: () => import("./pages/TrackingPage"),
  CopilotPage: () => import("./pages/CopilotPage"),
  RolePage: NATIVE ? webOnly : () => import("./pages/RolePage"),
  QueuePage: NATIVE ? webOnly : () => import("./pages/officer/QueuePage"),
  SettingsPage: NATIVE ? webOnly : () => import("./pages/officer/SettingsPage"),
  MemoPage: NATIVE ? webOnly : () => import("./pages/officer/MemoPage"),
  OverviewPage: NATIVE ? webOnly : () => import("./pages/officer/OverviewPage"),
  ComparePage: NATIVE ? webOnly : () => import("./pages/officer/ComparePage"),
  AuditPage: NATIVE ? webOnly : () => import("./pages/officer/AuditPage"),
  ModelPage: NATIVE ? webOnly : () => import("./pages/research/ModelPage"),
  FairnessLabPage: NATIVE ? webOnly : () => import("./pages/research/FairnessLabPage"),
  ClaimsPage: NATIVE ? webOnly : () => import("./pages/research/ClaimsPage"),
  DesignPage: NATIVE ? webOnly : () => import("./design/DesignPage"),
  MotionPage: NATIVE ? webOnly : () => import("./design/MotionPage"),
} as const;

type Name = keyof typeof LOADERS;

/** Each module exports a component of the same name; props are checked at the call site's
 *  module, so the lazy wrapper accepts any (React.lazy needs one concrete props type). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyComponent = ComponentType<any>;

const preloads: Partial<Record<Name, () => Promise<unknown>>> = {};

/**
 * A route component that suspends only until its chunk has loaded *once*. React.lazy alone
 * suspends on every first render, even for a chunk already fetched -- that one-frame gap
 * breaks the shared-element hop between /home and /result. After the chunk is in (prefetch
 * or first visit) this renders the real component synchronously.
 */
function named<N extends Name>(name: N) {
  let loaded: AnyComponent | null = null;
  const load = () =>
    LOADERS[name]().then((mod) => {
      loaded = (mod as unknown as Record<N, AnyComponent>)[name];
      return loaded;
    });
  preloads[name] = load;
  const Lazy = lazy(async () => ({ default: await load() }));
  function RouteComponent(props: Record<string, unknown>) {
    const Component = loaded;
    return Component ? <Component {...props} /> : <Lazy {...props} />;
  }
  RouteComponent.displayName = `Route(${name})`;
  return RouteComponent as AnyComponent;
}

export const AppShell = named("AppShell");
export const LoginPage = named("LoginPage");
export const ApplicantWelcome = named("ApplicantWelcome");
export const RegisterPage = named("RegisterPage");
export const ForgotPasswordPage = named("ForgotPasswordPage");
export const StaffPage = named("StaffPage");
export const ApplicantHome = named("ApplicantHome");
export const ResultPage = named("ResultPage");
export const PassportPage = named("PassportPage");
export const VerifyPage = named("VerifyPage");
export const ImprovePage = named("ImprovePage");
export const ConsentPage = named("ConsentPage");
export const HelpPage = named("HelpPage");
export const TrackingPage = named("TrackingPage");
export const CopilotPage = named("CopilotPage");
export const RolePage = named("RolePage");
export const QueuePage = named("QueuePage");
export const SettingsPage = named("SettingsPage");
export const MemoPage = named("MemoPage");
export const OverviewPage = named("OverviewPage");
export const ComparePage = named("ComparePage");
export const AuditPage = named("AuditPage");
export const ModelPage = named("ModelPage");
export const FairnessLabPage = named("FairnessLabPage");
export const ClaimsPage = named("ClaimsPage");
export const DesignPage = named("DesignPage");
export const MotionPage = named("MotionPage");

/** Chunks a direct visit to each path needs (the shell, then the page inside it). */
const BOOT: Record<string, Name[]> = {
  "/login": ["LoginPage"],
  "/register": ["RegisterPage"],
  "/forgot-password": ["ForgotPasswordPage"],
  "/staff": ["StaffPage"],
  "/home": ["AppShell", "ApplicantHome"],
  "/result": ["AppShell", "ResultPage"],
  "/improve": ["AppShell", "ImprovePage"],
  "/passport": ["AppShell", "PassportPage"],
  "/officer/queue": ["AppShell", "QueuePage"],
  "/officer/overview": ["AppShell", "OverviewPage"],
};

/**
 * Start fetching the current path's chunks at boot, in parallel with /auth/me. Otherwise a
 * direct visit to /home waited for the session, then the shell chunk, then the page chunk:
 * three round trips before the greeting (the mobile LCP) could paint.
 */
export function warmRoute(pathname: string): void {
  for (const name of BOOT[pathname.replace(/\/+$/, "") || "/"] ?? []) void preloads[name]?.().catch(() => undefined);
}

/** Warm the sign-in page (and its hero card) once the landing is idle. */
export function prefetchLogin(): void {
  void preloads.LoginPage?.().catch(() => undefined);
}

export function prefetchResult(): void {
  void preloads.ResultPage?.().catch(() => undefined);
}

/** Whole-screen fallback while the app chrome itself loads (blank page background). */
export function ScreenFallback() {
  return <div className="cs-route-fallback cs-route-fallback--screen" role="status" aria-label="Loading" />;
}

/** In-shell fallback while one page loads: keeps the chrome, reserves the page area. */
export function PageFallback() {
  return <div className="cs-route-fallback" role="status" aria-label="Loading" />;
}

/** A route: its own error boundary (reset per path), then the lazy chunk's Suspense. */
export function Page({ children }: { children: ReactNode }) {
  return (
    <RouteBoundary>
      <Suspense fallback={<PageFallback />}>{children}</Suspense>
    </RouteBoundary>
  );
}
