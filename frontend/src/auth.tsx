import { clearApplicationCache } from "./lib/myApplication";
import { createContext, startTransition, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { authApi, onSessionExpired, type AccountOut, type DemoPersona, type RegisterInput } from "./api";

export type Role = "applicant" | "officer" | "researcher";
export type { DemoPersona };

/**
 * The signed-in account, as the server reports it (GET /api/auth/me). The session itself is
 * a pair of httpOnly cookies: nothing about it is kept in localStorage, and nothing here
 * decides who may see what -- the API does (src/api/deps.py).
 */
export interface Session {
  id: string;
  name: string;
  role: Role;
  orgId: string | null;
  language: string | null;
  /** Applicants: masked mobile, last four digits only. */
  mobile: string | null;
  employeeId: string | null;
  /** Applicants: their newest application (null until the welcome wizard made one). */
  applicationId: string | null;
  /** A seeded "Try demo" account, or null for a real one. */
  demo: DemoPersona | null;
}

/** The seeded demo accounts behind "Try demo" (scripts/seed_demo.py creates them). */
export const DEMO_USERS: { persona: DemoPersona; name: string; role: Role; blurb: string }[] = [
  { persona: "asha", name: "Asha Verma", role: "applicant", blurb: "Borrower — sees her own application, reasons and recourse." },
  { persona: "rohan", name: "Rohan Iyer", role: "officer", blurb: "Loan officer — works the decision queue and audit trail." },
  { persona: "meera", name: "Dr. Meera Nair", role: "researcher", blurb: "Researcher — model card, fairness audit and claims." },
];

export const personaFor = (role: Role): DemoPersona => DEMO_USERS.find((u) => u.role === role)!.persona;

export function toSession(a: AccountOut): Session {
  return {
    id: a.id,
    name: a.display_name,
    role: a.role,
    orgId: a.org_id,
    language: a.language,
    mobile: a.mobile,
    employeeId: a.employee_id,
    applicationId: a.application_id,
    demo: a.demo ?? null,
  };
}

export type AuthStatus = "loading" | "ready";

interface AuthCtx {
  /** "loading" until the first /auth/me answers (signed in or not). */
  status: AuthStatus;
  session: Session | null;
  signInApplicant: (email: string, password: string) => Promise<Session>;
  resetPassword: (email: string, otp: string, password: string) => Promise<Session>;
  signInStaff: (employeeId: string, password: string) => Promise<Session>;
  register: (input: RegisterInput) => Promise<Session>;
  demoLogin: (persona: DemoPersona) => Promise<Session>;
  /** Re-read the account (e.g. after the wizard created the first application). */
  reload: () => Promise<Session | null>;
  logout: () => Promise<void>;
}

const Ctx = createContext<AuthCtx | null>(null);

/** A UI hint for the prerendered landing (index.html): "1" while signed in. Not a secret and
 *  not a credential -- the session is the httpOnly cookie -- only "skip the signed-out
 *  first paint". */
const SIGNED_IN_HINT = "creditsetu-signed-in";

function setSignedInHint(on: boolean) {
  try {
    if (on) localStorage.setItem(SIGNED_IN_HINT, "1");
    else localStorage.removeItem(SIGNED_IN_HINT);
  } catch {
    /* storage unavailable */
  }
}

/** /auth/me started at boot (main.tsx), before React's first render; AuthProvider uses it. */
let bootSession: ReturnType<typeof authApi.me> | null = null;

/** Ask for the session straight away: a signed-in page cannot paint until it answers. */
export function primeSession(): void {
  bootSession ??= authApi.me();
  bootSession.catch(() => undefined); // handled when AuthProvider takes it
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [session, setSession] = useState<Session | null>(null);

  const adopt = useCallback((a: AccountOut) => {
    const next = toSession(a);
    setSession((current) => {
      // Another account: forget the cached application, so it never shows someone else's.
      if (current?.id !== next.id) clearApplicationCache();
      return next;
    });
    setStatus("ready");
    return next;
  }, []);

  const reload = useCallback(
    () =>
      authApi.me().then(adopt, () => {
        setSession(null);
        setStatus("ready");
        return null;
      }),
    [adopt],
  );

  useEffect(() => {
    // The first answer on page load swaps the loading screen for a whole page: a transition,
    // so React renders it in slices instead of one long task. (Sign-in keeps `adopt` urgent:
    // it navigates straight after, and the guard must already see the session.)
    const first = bootSession ?? authApi.me();
    bootSession = null;
    void first.then(
      (account) => startTransition(() => void adopt(account)),
      () =>
        startTransition(() => {
          setSession(null);
          setStatus("ready");
        }),
    );
    // A call that came back 401 even after a refresh: the session ended (expired, revoked,
    // or signed out in another tab).
    return onSessionExpired(() => {
      clearApplicationCache();
      setSession(null);
    });
  }, [adopt]);

  useEffect(() => {
    if (status === "ready") setSignedInHint(Boolean(session));
  }, [status, session]);

  const signInApplicant = useCallback((email: string, password: string) => authApi.loginApplicant(email, password).then(adopt), [adopt]);
  const resetPassword = useCallback(
    (email: string, otp: string, password: string) => authApi.resetPassword(email, otp, password).then(adopt),
    [adopt],
  );
  const signInStaff = useCallback((employeeId: string, password: string) => authApi.loginStaff(employeeId, password).then(adopt), [adopt]);
  const register = useCallback((input: RegisterInput) => authApi.register(input).then(adopt), [adopt]);
  const demoLogin = useCallback((persona: DemoPersona) => authApi.demoLogin(persona).then(adopt), [adopt]);

  // Signing out revokes the refresh token on the server and forgets the cached application.
  const logout = useCallback(async () => {
    try {
      await authApi.logout();
    } catch {
      /* the cookies are cleared server-side when it answers; signed out here either way */
    }
    clearApplicationCache();
    setSession(null);
  }, []);

  const value = useMemo(
    () => ({ status, session, signInApplicant, resetPassword, signInStaff, register, demoLogin, reload, logout }),
    [status, session, signInApplicant, resetPassword, signInStaff, register, demoLogin, reload, logout],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthCtx {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
