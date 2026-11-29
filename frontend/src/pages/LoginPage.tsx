import { useEffect, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowRight } from "lucide-react";
import { useAuth } from "../auth";
import { Button, Switch } from "../components/ui";
import { greetingVoiceOn, requestGreeting, setGreetingVoice } from "../brand/Greeting";
import { languageTag, LANGUAGES, type LangCode } from "../i18n";
import { prefetchRoutes } from "../routes";
import { AuthLayout, destinationFor, errorText, FormError } from "./auth/AuthLayout";

export function rememberLanguage(code: string): void {
  try {
    localStorage.setItem("creditsetu-lang", code);
  } catch {
    /* ignore */
  }
}

/**
 * /login: applicant sign-in with mobile number and password (a cookie session; see
 * src/api/routes/auth.py). Staff sign in at /staff, new applicants register at /register,
 * judges use "Try demo" (/staff?demo=1). The language chips switch the page (and the spoken
 * welcome) at once.
 */
export function LoginPage() {
  const { status, session, signInApplicant } = useAuth();
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [mobile, setMobile] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [voice, setVoice] = useState(greetingVoiceOn);
  // Signing in is the next step from here: fetch the app's route chunks while idle.
  useEffect(() => prefetchRoutes(), []);

  if (status === "ready" && session && !busy) return <Navigate to={destinationFor(session)} replace />;

  const lang = (i18n.language as LangCode) ?? "en";

  function chooseLanguage(code: LangCode) {
    rememberLanguage(code);
    void i18n.changeLanguage(code);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const next = await signInApplicant(mobile, password);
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
          <label className="cs-field__label" htmlFor="login-mobile">
            {t("auth.mobile")}
          </label>
          <div className="cs-input-wrap">
            <span className="cs-input-wrap__prefix" aria-hidden="true">
              +91
            </span>
            <input
              id="login-mobile"
              className="cs-input cs-input--prefixed cs-input--prefixed-wide"
              type="tel"
              inputMode="numeric"
              autoComplete="tel-national"
              maxLength={14}
              required
              value={mobile}
              aria-describedby="login-mobile-hint"
              onChange={(e) => setMobile(e.target.value)}
            />
          </div>
          <span className="cs-field__hint" id="login-mobile-hint">
            {t("auth.mobileHint")}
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
        </div>
        <FormError message={error} />
        <Button className="cs-login__continue cs-btn--gradient" type="submit" disabled={busy || !mobile || !password}>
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
        <li>
          <Link className="cs-link" to="/staff">{t("auth.staff")}</Link>
        </li>
        <li>
          <Link className="cs-link cs-auth__demo" to="/staff?demo=1">{t("auth.tryDemo")}</Link>
        </li>
      </ul>
    </AuthLayout>
  );
}
