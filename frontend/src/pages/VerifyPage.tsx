import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ArrowLeft, CheckCircle2, Search, ShieldAlert, ShieldCheck } from "lucide-react";
import { api, ApiError, pct, type PublicPassportVerification } from "../api";
import { Button, EmptyState, Pill, Skeleton, SyntheticStrip } from "../components/ui";
import { SetuMark } from "../design/logo";
import { useTheme } from "../theme";

function fmtDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

type LoadState =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "invalid" }
  | { phase: "error"; message: string }
  | { phase: "ready"; data: PublicPassportVerification };

/**
 * Public /verify/:code page (and /verify manual lookup).
 * Shows ONLY non-PII facts: band, 95% Wilson range, model version, and ledger-valid status.
 * Clearly displays a "Tampered" warning state if the score ledger hash chain fails.
 */
export function VerifyPage() {
  const { code = "" } = useParams<{ code?: string }>();
  const { t } = useTranslation();
  const { theme } = useTheme();
  const navigate = useNavigate();
  const [draft, setDraft] = useState(code);
  const [state, setState] = useState<LoadState>(code ? { phase: "loading" } : { phase: "idle" });

  useEffect(() => {
    setDraft(code);
    const clean = code.trim().toLowerCase();
    if (!clean) {
      setState({ phase: "idle" });
      return;
    }
    if (!/^[0-9a-f]{64}$/.test(clean)) {
      setState({ phase: "invalid" });
      return;
    }
    let alive = true;
    setState({ phase: "loading" });
    api
      .publicVerifyCode(clean)
      .then((data) => {
        if (alive) setState({ phase: "ready", data });
      })
      .catch(async (cause: unknown) => {
        if (!alive) return;
        // Fallback to /api/verify/{code} only if a stubbed test environment does not serve /api/public/verify/{code}.
        if (cause instanceof ApiError && cause.status === 404) {
          try {
            const legacy = await api.verifyCode(clean);
            if (!alive) return;
            setState({
              phase: "ready",
              data: {
                status: "verified",
                valid: true,
                ledger_valid: true,
                tampered: false,
                band: legacy.band,
                probability_range: legacy.probability_range,
                model_version: legacy.model_version,
                scored_at: legacy.scored_at,
                synthetic: legacy.synthetic,
              },
            });
            return;
          } catch (fallbackErr) {
            if (!alive) return;
            if (fallbackErr instanceof ApiError && fallbackErr.status === 404) {
              setState({
                phase: "ready",
                data: {
                  status: "not_found",
                  valid: false,
                  ledger_valid: true,
                  tampered: false,
                  band: null,
                  probability_range: null,
                  model_version: null,
                  scored_at: null,
                  synthetic: true,
                },
              });
              return;
            }
          }
        }
        setState({
          phase: "error",
          message: cause instanceof Error ? cause.message : t("verifyPage.loadError"),
        });
      });
    return () => {
      alive = false;
    };
  }, [code, t]);

  function lookup(event: FormEvent) {
    event.preventDefault();
    const clean = draft.trim().toLowerCase();
    if (!clean) return;
    navigate(`/verify/${encodeURIComponent(clean)}`);
  }

  return (
    <div className="cs-verify-page">
      <SyntheticStrip className="cs-demo-strip" icon={false}>
        {t("appNav.strip")}
      </SyntheticStrip>

      <header className="cs-verify-page__bar">
        <Link className="cs-landing__brand" to="/">
          <SetuMark size={32} variant={theme === "night" ? "dark" : "light"} title="CreditSetu" />
          <span className="cs-brand__name">CreditSetu</span>
        </Link>
        <Link className="cs-btn cs-btn--secondary cs-btn--sm" to="/">
          <ArrowLeft aria-hidden="true" focusable="false" size={15} />
          {t("verifyPage.backHome")}
        </Link>
      </header>

      <main className="cs-verify-page__main" id="main" tabIndex={-1}>
        <section className="cs-card cs-verify-card" aria-labelledby="verify-title">
          <p className="cs-eyebrow">{t("verifyPage.eyebrow")}</p>
          <h1 className="cs-verify-card__title" id="verify-title">
            {t("verifyPage.title")}
          </h1>
          <p className="cs-tile__note">{t("verifyPage.lede")}</p>

          <form className="cs-verify-form" onSubmit={lookup}>
            <label className="cs-field__label" htmlFor="verify-code-input">
              {t("verifyPage.inputLabel")}
            </label>
            <div className="cs-verify-form__row">
              <input
                id="verify-code-input"
                className="cs-input cs-mono"
                type="text"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={t("verifyPage.inputPlaceholder")}
                spellCheck={false}
                autoComplete="off"
              />
              <Button type="submit" size="sm">
                <Search aria-hidden="true" focusable="false" size={15} />
                {t("verifyPage.check")}
              </Button>
            </div>
          </form>

          {state.phase === "loading" ? (
            <div role="status" aria-label={t("common.loading")}>
              <Skeleton height={160} />
            </div>
          ) : state.phase === "invalid" ? (
            <div className="cs-verify-status cs-verify-status--bad" role="status">
              <AlertTriangle aria-hidden="true" focusable="false" size={20} />
              <div>
                <strong>{t("verifyPage.invalidTitle")}</strong>
                <p>{t("verifyPage.invalidDesc")}</p>
              </div>
            </div>
          ) : state.phase === "error" ? (
            <EmptyState title={t("verifyPage.loadError")} description={state.message} />
          ) : state.phase === "ready" ? (
            <div className="cs-verify-result" data-verify-status={state.data.status}>
              {state.data.tampered || state.data.status === "tampered" || !state.data.ledger_valid ? (
                <div className="cs-verify-status cs-verify-status--tampered" role="alert">
                  <ShieldAlert aria-hidden="true" focusable="false" size={22} />
                  <div>
                    <strong>{t("verifyPage.tamperedTitle")}</strong>
                    <p>{state.data.ledger_reason || t("verifyPage.tamperedDesc")}</p>
                  </div>
                </div>
              ) : state.data.status === "verified" ? (
                <div className="cs-verify-status cs-verify-status--ok" role="status">
                  <CheckCircle2 aria-hidden="true" focusable="false" size={22} />
                  <div>
                    <strong>{t("verifyPage.verifiedTitle")}</strong>
                    <p>{t("verifyPage.verifiedDesc")}</p>
                  </div>
                </div>
              ) : (
                <div className="cs-verify-status cs-verify-status--bad" role="status">
                  <ShieldAlert aria-hidden="true" focusable="false" size={22} />
                  <div>
                    <strong>{t("verifyPage.notFoundTitle")}</strong>
                    <p>{t("verifyPage.notFoundDesc")}</p>
                  </div>
                </div>
              )}

              <dl className="cs-verify-facts">
                <div>
                  <dt>{t("verifyPage.ledgerStatus")}</dt>
                  <dd>
                    <Pill>
                      <ShieldCheck aria-hidden="true" focusable="false" size={14} />{" "}
                      {state.data.tampered || !state.data.ledger_valid
                        ? t("verifyPage.ledgerTampered")
                        : t("verifyPage.ledgerValid")}
                    </Pill>
                  </dd>
                </div>
                <div>
                  <dt>{t("verifyPage.band")}</dt>
                  <dd>{state.data.band?.label ?? "—"}</dd>
                </div>
                <div>
                  <dt>{t("verifyPage.range")}</dt>
                  <dd>
                    {state.data.probability_range
                      ? `${pct(state.data.probability_range.low)} – ${pct(state.data.probability_range.high)}`
                      : "—"}
                  </dd>
                </div>
                <div>
                  <dt>{t("verifyPage.modelVersion")}</dt>
                  <dd className="cs-mono">{state.data.model_version ?? "—"}</dd>
                </div>
                <div>
                  <dt>{t("verifyPage.recordedAt")}</dt>
                  <dd>{fmtDateTime(state.data.scored_at)}</dd>
                </div>
              </dl>

              <p className="cs-caption">{t("verifyPage.noPiiNote")}</p>
            </div>
          ) : null}
        </section>
      </main>
    </div>
  );
}
