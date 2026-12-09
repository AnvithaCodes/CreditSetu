import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { ApiError, authApi, type OtpPurpose, type OtpStatus } from "../../api";
import { Button } from "../../components/ui";
import { errorText } from "./AuthLayout";

/** Whether this server can send codes at all (GET /auth/otp/status), asked once per page. */
export function useOtpStatus(): OtpStatus | null | "error" {
  const [status, setStatus] = useState<OtpStatus | null | "error">(null);
  useEffect(() => {
    let live = true;
    authApi
      .otpStatus()
      .then((s) => live && setStatus(s))
      .catch(() => live && setStatus("error"));
    return () => {
      live = false;
    };
  }, []);
  return status;
}

/** Seconds left on a countdown that ticks once a second. */
function useCountdown(): [number, (seconds: number) => void] {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (left <= 0) return;
    const id = window.setTimeout(() => setLeft((s) => s - 1), 1000);
    return () => window.clearTimeout(id);
  }, [left]);
  return [left, setLeft];
}

/** A localised message for a failed POST /auth/otp. */
export function codeErrorText(cause: unknown, t: TFunction, purpose: OtpPurpose): string {
  if (cause instanceof ApiError && cause.status === 503) return t(purpose === "reset" ? "auth.resetUnavailable" : "auth.signupUnavailable");
  if (cause instanceof ApiError && cause.status === 429) {
    const seconds = Number(/(\d+)\s*s/.exec(cause.message)?.[1] ?? 0);
    return seconds ? t("auth.waitForCode", { s: seconds }) : t("auth.tooMany");
  }
  return errorText(cause, t("common.error"));
}

/**
 * The email field with its "Send code" button. The answer is the same whether or not the address
 * has an account, so the page only ever says "if this address can receive email, a code is on its
 * way" and never shows a code. After a send the button waits out the resend cooldown.
 */
export function EmailCodeField({
  id,
  purpose,
  email,
  onEmail,
  onSent,
  language,
  disabled,
}: {
  id: string;
  purpose: OtpPurpose;
  email: string;
  onEmail: (value: string) => void;
  onSent: (sent: { email: string; minutes: number } | null) => void;
  language?: string | null;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [sentOnce, setSentOnce] = useState(false);
  const [error, setError] = useState("");
  const [wait, setWait] = useCountdown();

  async function send() {
    setBusy(true);
    setError("");
    try {
      const res = await authApi.otp(email.trim(), purpose, language);
      setSentOnce(true);
      setWait(res.resend_after);
      onSent({ email: email.trim(), minutes: Math.max(1, Math.round(res.expires_in / 60)) });
    } catch (cause) {
      setError(codeErrorText(cause, t, purpose));
      if (cause instanceof ApiError && cause.status === 429) {
        const seconds = Number(/(\d+)\s*s/.exec(cause.message)?.[1] ?? 0);
        if (seconds) setWait(seconds);
      }
    } finally {
      setBusy(false);
    }
  }

  const valid = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim());
  return (
    <div className="cs-field">
      <label className="cs-field__label" htmlFor={id}>
        {t("auth.email")}
      </label>
      <div className="cs-auth__row">
        <input
          id={id}
          className="cs-input"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={254}
          required
          value={email}
          aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`}
          onChange={(e) => {
            onEmail(e.target.value);
            onSent(null);
            setSentOnce(false);
          }}
        />
        <Button variant="secondary" onClick={() => void send()} disabled={disabled || busy || !valid || wait > 0}>
          {wait > 0 ? t("auth.resendIn", { s: wait }) : sentOnce ? t("auth.resendCode") : t("auth.sendCode")}
        </Button>
      </div>
      <span className="cs-field__hint" id={`${id}-hint`}>
        {t("auth.emailHint")}
      </span>
      {error ? (
        <span className="cs-field__error" id={`${id}-error`} role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}
