import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowRight } from "lucide-react";
import { useAuth } from "../auth";
import { Button } from "../components/ui";
import { AuthLayout, destinationFor, errorText, FormError } from "./auth/AuthLayout";
import { EmailCodeField, useOtpStatus } from "./auth/EmailCode";

/**
 * /forgot-password: an applicant sets a new password with a code emailed to their address
 * (POST /auth/otp with purpose "reset", then POST /auth/password/reset). The page reads the same
 * for every address: whether it has an account is never shown. A successful reset signs in and
 * ends the account's other sessions. Staff passwords are reset by an administrator, not here.
 */
export function ForgotPasswordPage() {
  const { status, session, resetPassword } = useAuth();
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState<{ email: string; minutes: number } | null>(null);
  const [otp, setOtp] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const otpStatus = useOtpStatus();
  const unavailable = otpStatus && otpStatus !== "error" && (!otpStatus.available || otpStatus.read_only);

  if (status === "ready" && session && !busy) return <Navigate to={destinationFor(session)} replace />;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const next = await resetPassword(email.trim(), otp, password);
      navigate(destinationFor(next), { replace: true });
    } catch (cause) {
      setError(errorText(cause, t("common.error")));
      setBusy(false);
    }
  }

  return (
    <AuthLayout titleId="forgot-title" strip={t("auth.synthetic")}>
      <div className="cs-login__intro">
        <h2 className="cs-login__title" id="forgot-title">
          {t("auth.forgotTitle")}
        </h2>
        <p className="cs-login__lede">{t("auth.forgotLede")}</p>
      </div>

      {unavailable ? (
        <div className="cs-auth__otp" role="status">
          <p>
            <strong>{otpStatus.read_only ? t("auth.signupReadOnly") : t("auth.resetUnavailable")}</strong>
          </p>
          <p>{t("auth.signupUnavailableHelp")}</p>
        </div>
      ) : (
        <form className="cs-auth__form" onSubmit={submit} noValidate>
          <EmailCodeField
            id="forgot-email"
            purpose="reset"
            email={email}
            onEmail={setEmail}
            onSent={(next) => {
              setSent(next);
              if (next) setOtp("");
            }}
            language={i18n.language}
          />

          {sent ? (
            <div className="cs-auth__otp" role="status">
              <p>{t("auth.resetCodeSent", { email: sent.email, minutes: sent.minutes })}</p>
              {otpStatus && otpStatus !== "error" && otpStatus.channel === "console" ? (
                <p className="cs-auth__otp-demo">{t("auth.codeInLog")}</p>
              ) : null}
            </div>
          ) : null}

          <div className="cs-field">
            <label className="cs-field__label" htmlFor="forgot-otp">
              {t("auth.code")}
            </label>
            <input
              id="forgot-otp"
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
            <label className="cs-field__label" htmlFor="forgot-password">
              {t("auth.newPassword")}
            </label>
            <input
              id="forgot-password"
              className="cs-input"
              type="password"
              autoComplete="new-password"
              maxLength={128}
              required
              value={password}
              aria-describedby="forgot-password-hint"
              onChange={(e) => setPassword(e.target.value)}
            />
            <span className="cs-field__hint" id="forgot-password-hint">
              {t("auth.passwordRule")}
            </span>
          </div>

          <FormError message={error} />

          <Button
            className="cs-login__continue cs-btn--gradient"
            type="submit"
            disabled={busy || !sent || otp.length !== 6 || !password}
          >
            {busy ? t("auth.resetting") : t("auth.resetPassword")}
            <ArrowRight aria-hidden="true" focusable="false" size={18} />
          </Button>
        </form>
      )}

      <p className="cs-auth__links">
        {t("auth.rememberedIt")} <Link className="cs-link" to="/login">{t("auth.signInInstead")}</Link>
      </p>
    </AuthLayout>
  );
}
