import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { authApi } from "../api";
import { useAuth } from "../auth";
import { Button, LanguageTile } from "../components/ui";
import { requestGreeting } from "../brand/Greeting";
import { LANGUAGES, type LangCode } from "../i18n";
import { AuthLayout, destinationFor, errorText, FormError } from "./auth/AuthLayout";
import { rememberLanguage } from "./LoginPage";

/**
 * /register: applicant sign-up. The language comes FIRST (the rest of the form, the welcome
 * wizard and the spoken greeting follow it); then name, mobile, a one-time code and a
 * password. The code is mocked in the demo (OTP_MOCK): no SMS is sent and the page says so,
 * showing the code the server returned. Staff accounts are never made here (admin script or
 * invite only). A new account goes straight into the welcome wizard, which starts its own
 * application.
 */
export function RegisterPage() {
  const { status, session, register } = useAuth();
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [step, setStep] = useState<0 | 1>(0);
  const [language, setLanguage] = useState<LangCode | null>(null);
  const [name, setName] = useState("");
  const [mobile, setMobile] = useState("");
  const [otp, setOtp] = useState("");
  const [password, setPassword] = useState("");
  const [sent, setSent] = useState<{ mobile: string; demoCode: string | null } | null>(null);
  const [busy, setBusy] = useState<"idle" | "otp" | "create">("idle");
  const [error, setError] = useState("");
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (step === 1) headingRef.current?.focus();
  }, [step]);

  if (status === "ready" && session && busy !== "create") return <Navigate to={destinationFor(session)} replace />;

  function choose(code: LangCode) {
    setLanguage(code);
    rememberLanguage(code);
    void i18n.changeLanguage(code);
  }

  async function sendCode() {
    setBusy("otp");
    setError("");
    try {
      const res = await authApi.otp(mobile);
      setSent({ mobile, demoCode: res.demo_code });
      if (res.demo_code) setOtp("");
    } catch (cause) {
      setError(errorText(cause, t("common.error")));
    } finally {
      setBusy("idle");
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy !== "idle") return;
    setBusy("create");
    setError("");
    try {
      const next = await register({ name, mobile, password, otp, language });
      requestGreeting();
      navigate(destinationFor(next), { replace: true });
    } catch (cause) {
      setError(errorText(cause, t("common.error")));
      setBusy("idle");
    }
  }

  return (
    <AuthLayout titleId="register-title" strip={t("auth.synthetic")}>
      <div className="cs-login__intro">
        <p className="cs-eyebrow">{t("auth.stepOf", { n: step + 1, total: 2 })}</p>
        <h2 className="cs-login__title" id="register-title" ref={headingRef} tabIndex={-1}>
          {step === 0 ? t("auth.languageTitle") : t("auth.registerTitle")}
        </h2>
        {step === 0 ? <p className="cs-login__lede">{t("auth.languageLede")}</p> : null}
      </div>

      {step === 0 ? (
        <>
          <div className="cs-lang-grid cs-auth__langs" role="group" aria-label={t("login.language")}>
            {LANGUAGES.map((entry) => (
              <LanguageTile
                key={entry.code}
                code={entry.code}
                native={entry.native}
                label={entry.label}
                selected={language === entry.code}
                onSelect={(code) => choose(code as LangCode)}
              />
            ))}
          </div>
          <Button className="cs-login__continue cs-btn--gradient" disabled={!language} onClick={() => setStep(1)}>
            {t("auth.continue")}
            <ArrowRight aria-hidden="true" focusable="false" size={18} />
          </Button>
        </>
      ) : (
        <form className="cs-auth__form" onSubmit={submit} noValidate>
          <div className="cs-field">
            <label className="cs-field__label" htmlFor="register-name">
              {t("auth.name")}
            </label>
            <input
              id="register-name"
              className="cs-input"
              autoComplete="name"
              maxLength={128}
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="cs-field">
            <label className="cs-field__label" htmlFor="register-mobile">
              {t("auth.mobile")}
            </label>
            <div className="cs-auth__row">
              <div className="cs-input-wrap">
                <span className="cs-input-wrap__prefix" aria-hidden="true">
                  +91
                </span>
                <input
                  id="register-mobile"
                  className="cs-input cs-input--prefixed cs-input--prefixed-wide"
                  type="tel"
                  inputMode="numeric"
                  autoComplete="tel-national"
                  maxLength={14}
                  required
                  value={mobile}
                  aria-describedby="register-mobile-hint"
                  onChange={(e) => {
                    setMobile(e.target.value);
                    setSent(null);
                  }}
                />
              </div>
              <Button variant="secondary" onClick={() => void sendCode()} disabled={!mobile || busy !== "idle"}>
                {sent ? t("auth.resendCode") : t("auth.sendCode")}
              </Button>
            </div>
            <span className="cs-field__hint" id="register-mobile-hint">
              {t("auth.mobileHint")}
            </span>
          </div>

          {sent ? (
            <div className="cs-auth__otp" role="status">
              <p>{t("auth.codeSent", { mobile: sent.mobile })}</p>
              {sent.demoCode ? (
                <p className="cs-auth__otp-demo">{t("auth.demoCode", { code: sent.demoCode })}</p>
              ) : null}
            </div>
          ) : null}

          <div className="cs-field">
            <label className="cs-field__label" htmlFor="register-otp">
              {t("auth.code")}
            </label>
            <input
              id="register-otp"
              className="cs-input cs-auth__code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              required
              disabled={!sent}
              value={otp}
              onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))}
            />
          </div>

          <div className="cs-field">
            <label className="cs-field__label" htmlFor="register-password">
              {t("auth.password")}
            </label>
            <input
              id="register-password"
              className="cs-input"
              type="password"
              autoComplete="new-password"
              maxLength={128}
              required
              value={password}
              aria-describedby="register-password-hint"
              onChange={(e) => setPassword(e.target.value)}
            />
            <span className="cs-field__hint" id="register-password-hint">
              {t("auth.passwordRule")}
            </span>
          </div>

          <FormError message={error} />

          <div className="cs-auth__actions">
            <Button variant="secondary" onClick={() => setStep(0)}>
              <ArrowLeft aria-hidden="true" focusable="false" size={18} />
              {t("auth.back")}
            </Button>
            <Button
              className="cs-btn--gradient"
              type="submit"
              disabled={busy !== "idle" || !name.trim() || !sent || otp.length !== 6 || !password}
            >
              {busy === "create" ? t("auth.creating") : t("auth.create")}
              <ArrowRight aria-hidden="true" focusable="false" size={18} />
            </Button>
          </div>
        </form>
      )}

      <p className="cs-auth__links">
        {t("auth.haveAccount")} <Link className="cs-link" to="/login">{t("auth.signInInstead")}</Link>
      </p>
    </AuthLayout>
  );
}
