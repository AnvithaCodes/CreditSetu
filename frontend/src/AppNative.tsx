/* The Android app (VITE_NATIVE=1; vite.config.ts aliases ./AppRoot here). Applicant role only:
 * staff (officers, researchers) and the platform workspace stay on the web, so their routes and
 * chunks (Plotly, the observatory, the officer and research pages) are not in the APK. */
import { Suspense } from "react";
import { BrowserRouter, Link, Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider, useAuth } from "./auth";
import { AuthReady, LaunchLayer, PageTranslationHost, RoleGate, RoleTheme } from "./appChrome";
import { DemoTourProvider } from "./demo/DemoTour";
import { ApiErrorToast, NotFoundPage, OfflineBanner, RetryScope } from "./components/chrome/Resilience";
import { NativeBridge } from "./native/NativeBridge";
import { roleHome } from "./navigation";
import {
  AppShell,
  ApplicantHome,
  ApplicantWelcome,
  ConsentPage,
  CopilotPage,
  ForgotPasswordPage,
  HelpPage,
  ImprovePage,
  LoginPage,
  Page,
  PassportPage,
  RegisterPage,
  ResultPage,
  ScreenFallback,
  TrackingPage,
  VerifyPage,
} from "./routes";

/** "/" in the app: the applicant home when signed in, otherwise sign-in. */
function Start() {
  const { status, session } = useAuth();
  if (status === "loading") return <ScreenFallback />;
  return <Navigate to={session ? roleHome(session.role) : "/login"} replace />;
}

/** Staff accounts use the website; the app says so instead of a staff sign-in. */
function StaffOnWeb() {
  return (
    <main className="cs-auth cs-native-note" style={{ padding: "2rem 1.25rem", maxWidth: "32rem", margin: "0 auto" }}>
      <h1>Staff sign in on the web</h1>
      <p>
        The CreditSetu app is for applicants. Loan officers and researchers sign in on the CreditSetu website from a
        desktop browser.
      </p>
      <p>
        <Link className="cs-link" to="/login">Back to applicant sign-in</Link>
      </p>
    </main>
  );
}

const APPLICANT_PAGES = [
  ["/home", ApplicantHome],
  ["/result", ResultPage],
  ["/improve", ImprovePage],
  ["/consent", ConsentPage],
  ["/help", HelpPage],
  ["/tracking", TrackingPage],
  ["/copilot", CopilotPage],
  ["/passport", PassportPage],
] as const;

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
                <Routes>
                  <Route path="/" element={<Start />} />
                  <Route path="/index.html" element={<Start />} />
                  <Route path="/login" element={<LoginPage />} />
                  <Route path="/register" element={<RegisterPage />} />
                  <Route path="/forgot-password" element={<ForgotPasswordPage />} />
                  <Route path="/staff" element={<StaffOnWeb />} />
                  <Route path="/welcome" element={<AuthReady><Page><ApplicantWelcome /></Page></AuthReady>} />
                  <Route path="/verify" element={<Page><VerifyPage /></Page>} />
                  <Route path="/verify/:code" element={<Page><VerifyPage /></Page>} />
                  <Route element={<AppShell />}>
                    {APPLICANT_PAGES.map(([path, Component]) => (
                      <Route
                        key={path}
                        path={path}
                        element={
                          <RoleGate role="applicant">
                            <Page>
                              <Component />
                            </Page>
                          </RoleGate>
                        }
                      />
                    ))}
                    <Route path="/enterprise-passport" element={<Navigate replace to="/passport" />} />
                    <Route path="*" element={<Page><NotFoundPage /></Page>} />
                  </Route>
                </Routes>
              </Suspense>
            </RetryScope>
          </DemoTourProvider>
        </BrowserRouter>
      </RoleTheme>
    </AuthProvider>
  );
}
