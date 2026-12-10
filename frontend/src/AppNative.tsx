/* The Android app (VITE_NATIVE=1; vite.config.ts aliases ./AppRoot here). Every role and route of
 * the website (src/appRoutes.tsx): applicant, officer, researcher and the Platform / Enterprise
 * workspace, signed in with bearer tokens. Only "/" differs: there is no public landing in the
 * app, so it opens on sign-in, or the role home when a session is stored. */
import { Suspense } from "react";
import { BrowserRouter, Navigate } from "react-router-dom";
import { AuthProvider, useAuth } from "./auth";
import { LaunchLayer, PageTranslationHost, RoleTheme } from "./appChrome";
import { AppRoutes } from "./appRoutes";
import { DemoTourProvider } from "./demo/DemoTour";
import { ApiErrorToast, OfflineBanner, RetryScope } from "./components/chrome/Resilience";
import { NativeBridge } from "./native/NativeBridge";
import { roleHome } from "./navigation";
import { ScreenFallback } from "./routes";

/** "/" in the app: the role home when signed in, otherwise sign-in. */
function Start() {
  const { status, session } = useAuth();
  if (status === "loading") return <ScreenFallback />;
  return <Navigate to={session ? roleHome(session.role) : "/login"} replace />;
}

export function App() {
  return (
    <AuthProvider>
      <RoleTheme>
        <BrowserRouter>
          <DemoTourProvider>
            <NativeBridge />
            <PageTranslationHost />
            <OfflineBanner />
            <ApiErrorToast />
            <LaunchLayer />
            <RetryScope>
              <Suspense fallback={<ScreenFallback />}>
                <AppRoutes root={<Start />} />
              </Suspense>
            </RetryScope>
          </DemoTourProvider>
        </BrowserRouter>
      </RoleTheme>
    </AuthProvider>
  );
}
