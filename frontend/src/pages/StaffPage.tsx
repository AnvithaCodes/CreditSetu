import { apiCredentials, apiUrl } from "../lib/apiUrl";
import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowRight, BarChart3, Briefcase, UserRound } from "lucide-react";
import { DEMO_USERS, useAuth, type DemoPersona, type Role } from "../auth";
import { Button, Switch } from "../components/ui";
import { requestGreeting } from "../brand/greetingState";
import { AuthLayout, destinationFor, errorText, FormError } from "./auth/AuthLayout";

const ROLE_ICON: Record<Role, typeof UserRound> = { applicant: UserRound, officer: Briefcase, researcher: BarChart3 };
const ROLE_LABEL: Record<Role, string> = { applicant: "Applicant", officer: "Loan officer", researcher: "Researcher" };

/**
 * /staff: officers and researchers sign in with their employee ID and password. Staff
 * accounts are made only by the admin script or an invite (scripts/create_staff.py); there
 * is no sign-up here. "Try demo" (visible, a switch; on with ?demo=1) signs in one of the
 * three seeded demo users -- Asha (applicant), Rohan (officer), Meera (researcher) -- for
 * judges. Staff pages are in English, like the officer and research consoles.
 */
export function StaffPage() {
  const { status, session, signInStaff, demoLogin, reload } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [demo, setDemo] = useState(params.get("demo") === "1");
  // A role card on the landing names the role it came from: that sign-in is marked and focused.
  const wanted = params.get("role");
  const [employeeId, setEmployeeId] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<string>("idle");
  const [error, setError] = useState("");

  if (status === "ready" && session && busy === "idle") return <Navigate to={destinationFor(session)} replace />;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy !== "idle") return;
    setBusy("form");
    setError("");
    try {
      const next = await signInStaff(employeeId, password);
      requestGreeting();
      navigate(destinationFor(next), { replace: true });
    } catch (cause) {
      setError(errorText(cause, "Sign-in failed"));
      setBusy("idle");
    }
  }

  async function tryDemo(persona: DemoPersona) {
    if (busy !== "idle") return;
    setBusy(persona);
    setError("");
    try {
      const next = await demoLogin(persona);
      requestGreeting();
      navigate(destinationFor(next), { replace: true });
    } catch (cause) {
      setError(errorText(cause, "Demo sign-in is not available"));
      setBusy("idle");
    }
  }

  async function tryGovernanceDemo(empId: "AD-100" | "SP-101" | "CM-102") {
    if (busy !== "idle") return;
    setBusy(empId);
    setError("");
    try {
      const res = await fetch(apiUrl("/api/auth/demo-staff"), {
        method: "POST",
        credentials: apiCredentials(),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ employee_id: empId }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(typeof body?.detail === "string" ? body.detail : "Demo governance sign-in unavailable");
      }
      const next = await reload();
      requestGreeting();
      if (next) navigate(destinationFor(next), { replace: true });
    } catch (cause) {
      setError(errorText(cause, "Governance demo sign-in failed"));
      setBusy("idle");
    }
  }

  return (
    <AuthLayout titleId="staff-title" strip="Demo: synthetic data. No real bank data is read.">
      <div className="cs-login__intro">
        <p className="cs-eyebrow">Bank staff</p>
        <h2 className="cs-login__title" id="staff-title">
          {demo ? "Try the demo" : "Staff sign-in"}
        </h2>
        <p className="cs-login__lede">
          {demo
            ? "Sign in as a seeded demo user. Each role sees only its own workspace."
            : "Officers and researchers sign in with their employee ID. Accounts are issued by your administrator."}
        </p>
      </div>

      <Switch
        label="Try demo"
        description="Sign in as a seeded demo user (for judges and demos)."
        checked={demo}
        onChange={(on) => {
          setDemo(on);
          setError("");
        }}
      />

      {demo ? (
        <ul className="cs-auth__personas" aria-label="Demo users">
          {DEMO_USERS.map((user) => {
            const Icon = ROLE_ICON[user.role];
            return (
              <li key={user.persona}>
                <button
                  type="button"
                  className={`cs-role-tile cs-role-tile--button${wanted === user.role ? " cs-role-tile--wanted" : ""}`}
                  autoFocus={wanted === user.role}
                  disabled={busy !== "idle"}
                  aria-busy={busy === user.persona}
                  onClick={() => void tryDemo(user.persona)}
                >
                  <span className={`cs-role-tile__badge cs-role-tile__badge--${user.role}`} aria-hidden="true">
                    <Icon focusable="false" size={20} />
                  </span>
                  <span className="cs-role-tile__text">
                    <span className="cs-role-tile__name">
                      {user.name}
                      <span className="cs-role-tile__persona">{ROLE_LABEL[user.role]}</span>
                    </span>
                    <span className="cs-role-tile__desc">{user.blurb}</span>
                  </span>
                  <ArrowRight className="cs-role-tile__go" aria-hidden="true" focusable="false" size={18} />
                </button>
              </li>
            );
          })}
          <li className="cs-role-tile" style={{ display: "grid", gap: "8px", padding: "12px 14px" }}>
            <span className="cs-role-tile__desc" style={{ fontWeight: 600 }}>
              Unified governance demo accounts (Data Explorer, Workflows, Compliance)
            </span>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              <Button variant={wanted === "admin" ? "primary" : "secondary"} size="sm" autoFocus={wanted === "admin"} disabled={busy !== "idle"} onClick={() => void tryGovernanceDemo("AD-100")}>
                Admin (AD-100)
              </Button>
              <Button variant={wanted === "supervisor" ? "primary" : "secondary"} size="sm" autoFocus={wanted === "supervisor"} disabled={busy !== "idle"} onClick={() => void tryGovernanceDemo("SP-101")}>
                Supervisor (SP-101)
              </Button>
              <Button variant={wanted === "compliance" ? "primary" : "secondary"} size="sm" autoFocus={wanted === "compliance"} disabled={busy !== "idle"} onClick={() => void tryGovernanceDemo("CM-102")}>
                Compliance (CM-102)
              </Button>
            </div>
          </li>
        </ul>
      ) : (
        <form className="cs-auth__form" onSubmit={submit} noValidate>
          <div className="cs-field">
            <label className="cs-field__label" htmlFor="staff-id">
              Employee ID
            </label>
            <input
              id="staff-id"
              className="cs-input"
              autoComplete="username"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={32}
              required
              value={employeeId}
              placeholder="e.g. RM-114"
              onChange={(e) => setEmployeeId(e.target.value)}
            />
          </div>
          <div className="cs-field">
            <label className="cs-field__label" htmlFor="staff-password">
              Password
            </label>
            <input
              id="staff-password"
              className="cs-input"
              type="password"
              autoComplete="current-password"
              maxLength={128}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <Button className="cs-login__continue cs-btn--gradient" type="submit" disabled={busy !== "idle" || !employeeId || !password}>
            {busy === "form" ? "Signing in…" : "Sign in"}
            <ArrowRight aria-hidden="true" focusable="false" size={18} />
          </Button>
        </form>
      )}

      <FormError message={error} />

      <p className="cs-auth__links">
        Applying for a loan? <Link className="cs-link" to="/login">Applicant sign-in</Link>
      </p>
    </AuthLayout>
  );
}
