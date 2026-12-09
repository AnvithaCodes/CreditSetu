import { useTranslation } from "react-i18next";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { takeGreeting } from "./brand/greetingState";
import { launchEffectsAllowed, shouldShowSplash, Splash } from "./brand/Splash";
import { AuthProvider, useAuth, type Role } from "./auth";
import { DemoStage, DemoTourProvider } from "./demo/DemoTour";
import { ApiErrorToast, NotFoundPage, OfflineBanner, RetryScope } from "./components/chrome/Resilience";
import { ThemeProvider } from "./theme";
import { LandingPage } from "./pages/LandingPage";
import { ROLE_NAV, roleHome } from "./navigation";
import { PlatformAccess } from "./platform/Access";
import { platformRoutes } from "./platform/navigation";
import { NAV_REDIRECTS } from "./navModel";
import {
  AppShell,
  LoginPage,
  ApplicantHome,
  ApplicantWelcome,
  ConsentPage,
  CopilotPage,
  DesignPage,
  HelpPage,
  TrackingPage,
  ImprovePage,
  MotionPage,
  MemoPage,
  OverviewPage,
  ComparePage,
  AuditPage,
  Page,
  PassportPage,
  QueuePage,
  RegisterPage,
  ForgotPasswordPage,
  ResultPage,
  RolePage,
  ScreenFallback,
  SettingsPage,
  StaffPage,
  VerifyPage,
  ModelPage,
  FairnessLabPage,
  ClaimsPage,
} from "./routes";

// Whole-page machine translation runs only for a non-English language: its own chunk.
const PageTranslation = lazy(() => import("./lib/PageTranslation").then((mod) => ({ default: mod.PageTranslation })));
function PageTranslationHost() {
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
const EnterpriseWorkspace = lazy(() => import("./platform/Workspace"));
const SharedPassport = lazy(() => import("./platform/SharedPassportPage"));

function RoleTheme({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  return <ThemeProvider role={session?.role}>{children}</ThemeProvider>;
}


/**
 * Launch effects above every route: the splash when the app opens, and the spoken greeting on
 * the first screen after signing in (requested by the role picker).
 */
function LaunchLayer() {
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
function AuthReady({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  return status === "loading" ? <ScreenFallback /> : <>{children}</>;
}

/** Signed-in pages: wait for the first /auth/me, then sign-in (applicants at /login, staff
 *  at /staff) or the account's own home. The API enforces the same rules (src/api/deps.py). */
function RoleGate({ role, children }: { role: Role; children: ReactNode }) {
  const { status, session } = useAuth();
  if (status === "loading") return <ScreenFallback />;
  if (!session) return <Navigate to={role === "applicant" ? "/login" : "/staff"} replace />;
  if (session.role !== role) return <Navigate to={roleHome(session.role)} replace />;
  return <>{children}</>;
}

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
          <Routes>
            {/* Signed out, "/" is the public landing; signed in, it goes to the role home. */}
            <Route path="/" element={<LandingPage />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            <Route path="/staff" element={<StaffPage />} />
            <Route path="/demo" element={<DemoStage />} />
            <Route path="/welcome" element={<AuthReady><Page><ApplicantWelcome /></Page></AuthReady>} />

            <Route path="/passport/shared/:token" element={<Page><SharedPassport /></Page>} />
            <Route path="/verify" element={<Page><VerifyPage /></Page>} />
            <Route path="/verify/:code" element={<Page><VerifyPage /></Page>} />
            <Route element={<PlatformAccess><AppShell /></PlatformAccess>}>
              {platformRoutes.map(item => <Route key={item.to} path={item.to} element={<Page><EnterpriseWorkspace /></Page>} />)}
              <Route path="/registry/new" element={<Page><EnterpriseWorkspace /></Page>} />
              {/* The XGBoost lab, for officers (Model lab hub) and researchers. */}
              <Route path="/model-lab" element={<Page><EnterpriseWorkspace /></Page>} />
              {/* Hub URLs and retired routes of the simplified navigation (src/navModel.ts). */}
              {Object.entries(NAV_REDIRECTS).map(([from, to]) => (
                <Route key={from} path={from} element={<Navigate to={to} replace />} />
              ))}
              <Route path="/research" element={<Navigate to="/research/model" replace />} />
              <Route path="/design" element={<Page><DesignPage /></Page>} />
              <Route path="/design/motion" element={<Page><MotionPage /></Page>} />

              {/* The applicant home is the bento dashboard, not the shell page. */}
              <Route
                path="/home"
                element={
                  <RoleGate role="applicant">
                    <Page><ApplicantHome /></Page>
                  </RoleGate>
                }
              />

              <Route
                path="/result"
                element={
                  <RoleGate role="applicant">
                    <Page><ResultPage /></Page>
                  </RoleGate>
                }
              />

              {/* The officer workspace pages own their layout, not the shell placeholder. */}
              <Route
                path="/officer/queue"
                element={
                  <RoleGate role="officer">
                    <Page><QueuePage /></Page>
                  </RoleGate>
                }
              />
              {(
                [
                  ["/officer/overview", OverviewPage],
                  ["/officer/compare", ComparePage],

                ] as const
              ).map(([path, Component]) => (
                <Route
                  key={path}
                  path={path}
                  element={
                    <RoleGate role="officer">
                      <Page>
                        <Component />
                      </Page>
                    </RoleGate>
                  }
                />
              ))}
              <Route path="/officer/audit" element={<RoleGate role="officer"><Page><EnterpriseWorkspace officerAudit={<AuditPage />} /></Page></RoleGate>} />
              <Route
                path="/officer/settings"
                element={
                  <RoleGate role="officer">
                    <Page><SettingsPage /></Page>
                  </RoleGate>
                }
              />
              <Route
                path="/officer/memo"
                element={
                  <RoleGate role="officer">
                    <Page><MemoPage /></Page>
                  </RoleGate>
                }
              />

              {/* The research lab: one page per route (slice 19). */}
              {(
                [
                  ["/research/model", <ModelPage />],
                  ["/research/fairness", <FairnessLabPage />],
                  ["/research/claims", <ClaimsPage />],
                  ["/research/audit", <AuditPage audience="research" />],
                ] as const
              ).map(([path, element]) => (
                <Route
                  key={path}
                  path={path}
                  element={
                    <RoleGate role="researcher">
                      <Page>{element}</Page>
                    </RoleGate>
                  }
                />
              ))}

              {/* The applicant's own pages (no shell placeholders). */}
              {(
                [
                  ["/improve", ImprovePage],
                  ["/consent", ConsentPage],
                  ["/help", HelpPage],
                  ["/tracking", TrackingPage],
                  ["/copilot", CopilotPage],
                ] as const
              ).map(([path, Component]) => (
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

              <Route path="/enterprise-passport" element={<RoleGate role="applicant"><Navigate replace to="/passport" /></RoleGate>} />
              <Route
                path="/passport"
                element={
                  <RoleGate role="applicant">
                    <Page><PassportPage /></Page>
                  </RoleGate>
                }
              />

              {(Object.keys(ROLE_NAV) as Role[]).flatMap((role) =>
                ROLE_NAV[role].flatMap((group) =>
                  // Pages rendered above are not shell placeholders.
                  group.items
                    .filter(
                      (item) =>
                        item.to !== "/home" &&
                        item.to !== "/result" &&
                        item.to !== "/improve" &&
                        item.to !== "/consent" &&
                        item.to !== "/help" &&
                        item.to !== "/officer/queue" &&
                        item.to !== "/officer/overview" &&
                        item.to !== "/officer/compare" &&
                        item.to !== "/officer/audit" &&
                        item.to !== "/officer/settings" &&
                        item.to !== "/officer/memo" &&
                        item.to !== "/research/model" &&
                        item.to !== "/model-lab" &&
                        item.to !== "/research/fairness" &&
                        item.to !== "/research/claims" &&
                        item.to !== "/research/audit",
                    )
                    .map((item) => (
                      <Route
                        key={item.to}
                        path={item.to}
                        element={
                          <RoleGate role={role}>
                            <Page><RolePage role={role} item={item} /></Page>
                          </RoleGate>
                        }
                      />
                    )),
                ),
              )}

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
