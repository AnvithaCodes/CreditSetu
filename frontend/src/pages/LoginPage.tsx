import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowRight } from "lucide-react";
import { useAuth } from "../auth";
import { Button, Switch } from "../components/ui";
import { greetingVoiceOn, requestGreeting, setGreetingVoice } from "../brand/greetingState";
import { languageTag, LANGUAGES, type LangCode } from "../i18n";
import { AuthLayout, destinationFor, errorText, FormError } from "./auth/AuthLayout";
import { NATIVE_BUILD } from "../lib/platform";

export function rememberLanguage(code: string): void {
  try {
    localStorage.setItem("creditsetu-lang", code);
  } catch {
    /* ignore */
  }
}

/**
 * /login: applicant sign-in with email and password (a cookie session; see
 * src/api/routes/auth.py). Accounts made before email sign-up can still use their mobile number
 * in the same field. "Forgot password?" goes to /forgot-password (an emailed code). Staff sign in at /staff, new applicants register at /register,
 * judges use "Try demo" (/staff?demo=1). The language chips switch the page (and the spoken
 * welcome) at once.
 */
export function LoginPage() {
  const { status, session, signInApplicant, demoLogin } = useAuth();
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [voice, setVoice] = useState(greetingVoiceOn);

  if (status === "ready" && session && !busy) return <Navigate to={destinationFor(session)} replace />;

  const lang = (i18n.language as LangCode) ?? "en";

  function chooseLanguage(code: LangCode) {
    rememberLanguage(code);
    void i18n.changeLanguage(code);
  }

  /** The app: "Try demo" signs in the applicant demo account (Asha) directly. */
  async function tryDemo() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const next = await demoLogin("asha");
      setGreetingVoice(voice);
      requestGreeting();
      navigate(destinationFor(next), { replace: true });
    } catch (cause) {
      setError(errorText(cause, "Demo sign-in is not available"));
      setBusy(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const next = await signInApplicant(identifier, password);
      setGreetingVoice(voice);
      requestGreeting();
      navigate(destinationFor(next), { replace: true });
    } catch (cause) {
      setError(errorText(cause, t("common.error")));
      setBusy(false);
    }
  }

  return (
    <AuthLayout titleId="login-title" strip={t("auth.synthetic")}>
      <div className="cs-login__intro">
        <h2 className="cs-login__title" id="login-title">
          {t("auth.signInTitle")}
        </h2>
        <p className="cs-login__lede">{t("auth.signInLede")}</p>
      </div>

      <div className="cs-login__langs" role="group" aria-label={t("login.language")}>
        {LANGUAGES.map((entry) => (
          <button
            key={entry.code}
            type="button"
            className="cs-langchip"
            lang={languageTag(entry.code)}
            aria-pressed={lang === entry.code}
            onClick={() => chooseLanguage(entry.code)}
          >
            {entry.native}
          </button>
        ))}
      </div>

      <form className="cs-auth__form" onSubmit={submit} noValidate>
        <div className="cs-field">
          <label className="cs-field__label" htmlFor="login-email">
            {t("auth.email")}
          </label>
          <input
            id="login-email"
            className="cs-input"
            type="text"
            inputMode="email"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={254}
            required
            value={identifier}
            aria-describedby="login-email-hint"
            onChange={(e) => setIdentifier(e.target.value)}
          />
          <span className="cs-field__hint" id="login-email-hint">
            {t("auth.signInHint")}
          </span>
        </div>
        <div className="cs-field">
          <label className="cs-field__label" htmlFor="login-password">
            {t("auth.password")}
          </label>
          <input
            id="login-password"
            className="cs-input"
            type="password"
            autoComplete="current-password"
            maxLength={128}
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <Link className="cs-link cs-auth__forgot" to="/forgot-password">
            {t("auth.forgot")}
          </Link>
        </div>
        <FormError message={error} />
        <Button className="cs-login__continue cs-btn--gradient" type="submit" disabled={busy || !identifier.trim() || !password}>
          {busy ? t("auth.signingIn") : t("auth.signIn")}
          <ArrowRight aria-hidden="true" focusable="false" size={18} />
        </Button>
      </form>

      <Switch
        label={t("login.voice")}
        description={t("login.voiceHint")}
        checked={voice}
        onChange={(on) => {
          setVoice(on);
          // Persist at once: the choice must hold when sign-in happens on /staff (demo).
          setGreetingVoice(on);
        }}
      />

      <ul className="cs-auth__links">
        <li>
          {t("auth.newHere")} <Link className="cs-link" to="/register">{t("auth.createAccount")}</Link>
        </li>
        {NATIVE_BUILD ? (
          <>
            <li>
              <button type="button" className="cs-link cs-auth__demo" disabled={busy} onClick={() => void tryDemo()}>
                {t("auth.tryDemo")} (Asha)
              </button>
            </li>
            <li className="cs-auth__note">Bank staff: sign in on the CreditSetu website.</li>
          </>
        ) : (
          <>
            <li>
              <Link className="cs-link" to="/staff">{t("auth.staff")}</Link>
            </li>
            <li>
              <Link className="cs-link cs-auth__demo" to="/staff?demo=1">{t("auth.tryDemo")}</Link>
            </li>
          </>
        )}
      </ul>
    </AuthLayout>
  );
}
