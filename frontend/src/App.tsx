import { Suspense } from "react";
import { BrowserRouter } from "react-router-dom";
import { AuthProvider } from "./auth";
import { LaunchLayer, PageTranslationHost, RoleTheme } from "./appChrome";
import { AppRoutes } from "./appRoutes";
import { DemoTourProvider } from "./demo/DemoTour";
import { ApiErrorToast, OfflineBanner, RetryScope } from "./components/chrome/Resilience";
import { LandingPage } from "./pages/LandingPage";
import { ScreenFallback } from "./routes";

/* The website. Signed out, "/" is the public landing; signed in, it goes to the role home. */
export function App() {
  return (
    <AuthProvider>
      <RoleTheme>
        <BrowserRouter>
          <DemoTourProvider>
            <PageTranslationHost />
            <OfflineBanner />
            <ApiErrorToast />
            <LaunchLayer />
            <RetryScope>
              <Suspense fallback={<ScreenFallback />}>
                <AppRoutes root={<LandingPage />} />
              </Suspense>
            </RetryScope>
          </DemoTourProvider>
        </BrowserRouter>
      </RoleTheme>
    </AuthProvider>
  );
}
