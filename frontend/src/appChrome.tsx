/* Route helpers shared by the web app (App.tsx) and the Android app (AppNative.tsx). */
import { useTranslation } from "react-i18next";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { takeGreeting } from "./brand/greetingState";
import { launchEffectsAllowed, shouldShowSplash, Splash } from "./brand/Splash";
import { useAuth, type Role } from "./auth";
import { ThemeProvider } from "./theme";
import { roleHome } from "./navigation";
import { ScreenFallback } from "./routes";

// Whole-page machine translation runs only for a non-English language: its own chunk.
const PageTranslation = lazy(() => import("./lib/PageTranslation").then((mod) => ({ default: mod.PageTranslation })));
export function PageTranslationHost() {
  const { i18n } = useTranslation();
  if (!i18n.language || i18n.language === "en") return null;
  return (
    <Suspense fallback={null}>
      <PageTranslation />
    </Suspense>
  );
}

// The greeting (and the speech it brings) loads only when one is shown, after sign-in.
const Greeting = lazy(() => import("./brand/Greeting").then((mod) => ({ default: mod.Greeting })));

export function RoleTheme({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  return <ThemeProvider role={session?.role}>{children}</ThemeProvider>;
}


/**
 * Launch effects above every route: the splash when the app opens, and the spoken greeting on
 * the first screen after signing in (requested by the role picker).
 */
export function LaunchLayer() {
  const location = useLocation();
  const { session } = useAuth();
  const [splash, setSplash] = useState(() => shouldShowSplash(location.pathname, location.search));
  const [greet, setGreet] = useState(false);
  useEffect(() => {
    if (session && takeGreeting() && launchEffectsAllowed(location.search)) setGreet(true);
  }, [location.pathname, location.search, session]);
  return (
    <>
      {splash ? <Splash onDone={() => setSplash(false)} /> : null}
      {greet && session && !splash ? (
        <Suspense fallback={null}>
          <Greeting name={session.name} role={session.role} onDone={() => setGreet(false)} />
        </Suspense>
      ) : null}
    </>
  );
}

/** Render only once the first /auth/me has answered (pages that read the account on mount). */
export function AuthReady({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  return status === "loading" ? <ScreenFallback /> : <>{children}</>;
}

/** Signed-in pages: wait for the first /auth/me, then sign-in (applicants at /login, staff
 *  at /staff) or the account's own home. The API enforces the same rules (src/api/deps.py). */
export function RoleGate({ role, children }: { role: Role; children: ReactNode }) {
  const { status, session } = useAuth();
  if (status === "loading") return <ScreenFallback />;
  if (!session) return <Navigate to={role === "applicant" ? "/login" : "/staff"} replace />;
  if (session.role !== role) return <Navigate to={roleHome(session.role)} replace />;
  return <>{children}</>;
}

