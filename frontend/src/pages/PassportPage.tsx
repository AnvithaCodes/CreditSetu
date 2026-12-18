import { useEffect, useState } from "react";
import { publicWebOrigin } from "../lib/apiUrl";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ExternalLink, Printer } from "lucide-react";
import {
  api,
  ApiError,
  DECISION_TEXT,
  pct,
  type CreditPassport,
  type ModelCard,
  type PassportVerification,
} from "../api";
import { LoanSwitcher } from "../components/applicant/LoanSwitcher";
import { useSelectedLoan } from "../lib/selectedLoan";
import { useAuth } from "../auth";
import { CardListen } from "../components/applicant/CardListen";
import { FairnessReceipt } from "../components/applicant/FairnessReceipt";
import { Button, EmptyState, Select, Skeleton } from "../components/ui";
import { QrCard } from "../demo/QrCard";
import { PassportShare } from "../components/applicant/PassportShare";
import { caseLabel } from "../lib/ids";
import { usePlatformText } from "../platform/usePlatformText";
import { call, Status, useResource } from "../platform/client";
import type { Enterprise } from "../platform/client";
import "../platform/platform.css";

type EnterpriseSnapshot = {
  id: number;
  created_at: number;
  share_token?: string;
  share_expires?: number;
  payload: {
    enterprise: string;
    sector?: string;
    district?: string;
    decision?: CreditPassport["decision"];
    probability?: number | null;
    model_version?: string | null;
    recorded_at?: number;
    assessment_count?: number;
  };
};

type Missing = { title: string; description: string };

type CodeCheck =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "matched"; result: PassportVerification }
  | { state: "failed"; message: string };

const NOT_LINKED = (name: string | undefined): Missing => ({
  title: "No application is linked to you yet",
  description: `A passport summarises the application that belongs to the persona you signed in as. Nothing is linked to ${name ?? "this account"
    }. Sign in as the demo applicant to see one.`,
});

const NO_DECISION: Missing = {
  title: "Your passport is not ready",
  description: "There is no recorded decision to summarise yet. It appears here once your application is scored.",
};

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

function verifyUrlFor(code: string): string {
  return `${publicWebOrigin()}/verify/${code}`;
}

/**
 * Applicant-facing Credit Passport: one A4 page with the band, the honest
 * range, the three strongest reasons, Fairness Receipt, consent time, the model
 * version, QR code linking to /verify/:code, and the SHA-256 verification code.
 */
export function PassportPage() {
  const { t } = useTranslation();
  const label = usePlatformText();
  const { session } = useAuth();
  const [loan] = useSelectedLoan(session?.id ?? null);
  const [passport, setPassport] = useState<CreditPassport | null>(null);
  const [card, setCard] = useState<ModelCard | null>(null);
  const [error, setError] = useState("");
  const [missing, setMissing] = useState<Missing | null>(null);
  const [check, setCheck] = useState<CodeCheck>({ state: "idle" });
  const [loading, setLoading] = useState(true);
  const [enterpriseId, setEnterpriseId] = useState("");
  const enterprises = useResource<Enterprise[]>("/enterprises");
  const enterprise = enterprises.data?.find((row) => String(row.id) === enterpriseId);
  const endpoint = enterprise ? "/enterprises/" + enterprise.id + "/passports" : null;
  const snapshots = useResource<EnterpriseSnapshot[]>(endpoint);
  const [generated, setGenerated] = useState<Record<number, EnterpriseSnapshot>>({});
  const [generationError, setGenerationError] = useState("");
  const [generating, setGenerating] = useState(false);
  const fresh = enterprise ? generated[enterprise.id] : undefined;
  const snapshot = fresh ?? snapshots.data?.[0];

  async function generate() {
    if (!endpoint || !enterprise) return;
    setGenerating(true);
    setGenerationError("");
    try {
      const result = await call<EnterpriseSnapshot>(endpoint, "POST", { valid_for_hours: 24 });
      setGenerated((current) => ({ ...current, [enterprise.id]: result }));
      snapshots.reload();
    } catch (err) {
      setGenerationError((err as Error).message);
    } finally {
      setGenerating(false);
    }
  }

  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError("");
    setMissing(null);
    setCheck({ state: "idle" });
    const identity = session?.id ?? null;
    if (!identity) {
      setMissing(NOT_LINKED(session?.name));
      setLoading(false);
      return;
    }
    Promise.all([api.myPassport(loan), api.modelCard().catch(() => null)])
      .then(([next, nextCard]) => {
        if (!alive) return;
        setPassport(next);
        setCard(nextCard);
        setLoading(false);
      })
      .catch((reason: unknown) => {
        if (!alive) return;
        if (reason instanceof ApiError && reason.status === 404) setMissing(NOT_LINKED(session?.name));
        else if (reason instanceof ApiError && reason.status === 409) setMissing(NO_DECISION);
        else setError(reason instanceof Error ? reason.message : "The passport did not load.");
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [reloadKey, session, loan]);

  function checkCode(code: string) {
    setCheck({ state: "checking" });
    api
      .verifyCode(code)
      .then((result) => setCheck({ state: "matched", result }))
      .catch((reason: unknown) =>
        setCheck({
          state: "failed",
          message:
            reason instanceof ApiError && reason.status === 404
              ? "No recorded decision matches this code."
              : "The check could not be completed. Try again.",
        }),
      );
  }

  const range = passport?.probability_range ?? null;
  const band = passport?.band ?? null;

  return (
    <div className={`cs-page cs-passport-page${enterprise ? "" : " cs-passport-page--side"}`}>
      <div className="cs-passport-page__bar cs-no-print">
        <Link className="cs-btn cs-btn--secondary cs-btn--sm" to="/home">
          <ArrowLeft aria-hidden="true" focusable="false" size={15} />
          Back to my application
        </Link>
        <Button onClick={() => window.print()} disabled={enterprise ? !snapshot : !passport}>
          <Printer aria-hidden="true" focusable="false" size={15} />
          Print / save PDF
        </Button>
      </div>

      <div className="plat-shell cs-no-print">
        <Select
          label={label("Passport for")}
          value={enterpriseId}
          disabled={generating}
          onChange={(event) => {
            setEnterpriseId(event.target.value);
            setGenerationError("");
          }}
          options={[
            { value: "", label: label("My application") },
            ...(enterprises.data ?? []).map((row) => ({ value: String(row.id), label: row.name })),
          ]}
        />
        {/* Only a failure is worth a line here: a loading line would push the passport down. */}
        <Status error={enterprises.error} />
        <CardListen
          id="passport-read-aloud"
          text={`${label("Passport for")}: ${enterprise?.name ?? label("My application")}.`}
        />
      </div>

      {enterprise ? null : <PassportShare url={passport ? verifyUrlFor(passport.verification_code) : null} />}

      {enterprise ? (
        <article className="cs-passport" aria-label="Credit Passport">
          <span className="cs-passport__watermark" aria-hidden="true">
            Synthetic demo
          </span>
          <header className="cs-passport__head">
            <div>
              <p className="cs-passport__kicker">CreditSetu · Applicant copy</p>
              <h1 className="cs-passport__title">Credit Passport</h1>
              <p className="cs-passport__sub">
                {enterprise.name} · {enterprise.district}
                {snapshot ? <> · issued {fmtDateTime(new Date(snapshot.created_at * 1000).toISOString())}</> : null}
              </p>
            </div>
            <div className="cs-passport__decision">
              <p className="cs-passport__label">{label("Decision")}</p>
              <p className="cs-passport__decision-value">
                {snapshot?.payload.decision ? DECISION_TEXT[snapshot.payload.decision] : "Unavailable"}
              </p>
            </div>
          </header>
          <section className="cs-passport__band" aria-label="Model estimate">
            <div>
              <p className="cs-passport__label">Repayment estimate</p>
              <p className="cs-passport__band-value">{pct(snapshot?.payload.probability)}</p>
              <p className="cs-passport__hint">From the assessment recorded in this snapshot.</p>
            </div>
            <div>
              <p className="cs-passport__label">{label("Model version")}</p>
              <p className="cs-passport__meta-value cs-passport__meta-value--mono">
                {snapshot?.payload.model_version ?? "—"}
              </p>
            </div>
          </section>
          <section className="cs-passport__meta" aria-label="Record details">
            <div>
              <p className="cs-passport__label">Enterprise</p>
              <p className="cs-passport__meta-value">{enterprise.name}</p>
            </div>
            <div>
              <p className="cs-passport__label">Sector</p>
              <p className="cs-passport__meta-value">{enterprise.sector}</p>
            </div>
            <div>
              <p className="cs-passport__label">Snapshot record</p>
              <p className="cs-passport__meta-value">{snapshot ? `#${snapshot.id}` : "—"}</p>
            </div>
          </section>
          <section className="cs-passport__verify cs-no-print" aria-label="Passport sharing">
            <Status busy={snapshots.busy} error={generationError || snapshots.error} />
            {!snapshots.busy && !snapshot && (
              <p className="cs-passport__hint">Generate a passport from this enterprise’s current records.</p>
            )}
            <Button variant="secondary" onClick={() => void generate()} disabled={generating}>
              {generating ? label("Loading…") : label("Passport verification code")}
            </Button>
            {fresh?.share_token && (
              <div role="status">
                <p className="cs-passport__code">{fresh.share_token}</p>
                <p className="cs-passport__hint">Give this code to your officer. It expires after 24 hours.</p>
              </div>
            )}
          </section>
          <footer className="cs-passport__foot">
            Synthetic demonstration data. This passport does not constitute a real credit decision.
          </footer>
        </article>
      ) : (
        <>
          {loading || error || !passport ? <h1 className="cs-sr-only">Credit Passport</h1> : null}
          <LoanSwitcher />

          {loading ? (
            <div role="status" aria-label="Loading your passport">
              <Skeleton height={620} />
            </div>
          ) : missing ? (
            <EmptyState
              title={missing.title}
              description={missing.description}
              action={
                <Button variant="secondary" onClick={() => setReloadKey((value) => value + 1)}>
                  Check again
                </Button>
              }
            />
          ) : error || !passport ? (
            <EmptyState
              title="Your passport did not load"
              description={error || "The service did not answer. Nothing about your application changed."}
              action={
                <Button variant="secondary" onClick={() => setReloadKey((value) => value + 1)}>
                  Try again
                </Button>
              }
            />
          ) : (
            <article className="cs-passport" aria-label="Credit Passport" data-source-target="passport">
              <span className="cs-passport__watermark" aria-hidden="true">
                Synthetic demo
              </span>

              <header className="cs-passport__head">
                <div>
                  <p className="cs-passport__kicker">CreditSetu · Applicant copy</p>
                  <h1 className="cs-passport__title">Credit Passport</h1>
                  <p className="cs-passport__sub">
                    {caseLabel(passport.reference, passport.applicant_id, "Applicant ")} · one page · issued{" "}
                    {fmtDateTime(passport.generated_at)}
                  </p>
                </div>
                <div className="cs-passport__decision">
                  <p className="cs-passport__label">{label("Decision")}</p>
                  <p className="cs-passport__decision-value">{DECISION_TEXT[passport.decision]}</p>
                </div>
              </header>

              <section className="cs-passport__band" aria-labelledby="passport-band">
                <div>
                  <p className="cs-passport__label" id="passport-band">
                    Likelihood band
                  </p>
                  <p className="cs-passport__band-value">{band?.label ?? "No band yet"}</p>
                  <p className="cs-passport__hint">
                    {band
                      ? `Held-out applicants in this band repaid ${pct(band.observed, 0)} of the time (n = ${band.n}).`
                      : "The model card has no reliability bins for this version."}
                  </p>
                </div>
                <div>
                  <p className="cs-passport__label">95% range</p>
                  <p className="cs-passport__range-value">{range ? `${pct(range.low)} – ${pct(range.high)}` : "—"}</p>
                  <p className="cs-passport__hint">
                    {range
                      ? `Centred on ${pct(range.estimate)}; the interval is a Wilson range over ${range.n} held-out cases.`
                      : "A range is unavailable for this decision."}
                  </p>
                </div>
              </section>

              <section className="cs-passport__section" aria-labelledby="passport-reasons">
                <h2 className="cs-passport__section-title" id="passport-reasons">
                  Three reasons behind the decision
                </h2>
                {passport.reasons.length > 0 ? (
                  <ol className="cs-passport__reasons">
                    {passport.reasons.map((reason) => (
                      <li key={reason.feature}>
                        <span className="cs-passport__reason-label">{reason.label}</span>
                        <span className="cs-passport__reason-text">{reason.text}</span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="cs-passport__hint">No reasons were recorded with this decision.</p>
                )}
              </section>

              <FairnessReceipt card={card} compact id="passport-fairness" />

              <section className="cs-passport__meta" aria-label="Record details">
                <div>
                  <p className="cs-passport__label">Consent recorded</p>
                  <p className="cs-passport__meta-value">
                    {passport.decided_without_consent
                      ? "Not in force: this decision was recorded while consent was withdrawn"
                      : `${fmtDateTime(passport.consent_at)}${passport.consent_withdrawn ? " · since withdrawn" : ""}`}
                  </p>
                </div>
                <div>
                  <p className="cs-passport__label">{label("Model version")}</p>
                  <p className="cs-passport__meta-value cs-passport__meta-value--mono">
                    {passport.model_version}
                  </p>
                </div>
                <div>
                  <p className="cs-passport__label">Score record</p>
                  <p className="cs-passport__meta-value">#{passport.score_id}</p>
                </div>
                <div>
                  <p className="cs-passport__label">Decision scored</p>
                  <p className="cs-passport__meta-value">{fmtDateTime(passport.scored_at)}</p>
                </div>
              </section>

              <section className="cs-passport__verify cs-passport__verify--split" aria-labelledby="passport-verify">
                <div className="cs-passport__verify-text">
                  <p className="cs-passport__label" id="passport-verify">
                    Verification code
                  </p>
                  <p className="cs-passport__code">{passport.verification_code}</p>
                  <p className="cs-passport__hint">
                    SHA-256 of the immutable score record. Anyone can check it at{" "}
                    <span className="cs-mono">/verify/{passport.verification_code.slice(0, 8)}…</span> — returns only
                    band, range, model version and ledger status, with no PII.
                  </p>
                  <div className="cs-passport__check cs-no-print">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => checkCode(passport.verification_code)}
                      disabled={check.state === "checking"}
                    >
                      {check.state === "checking" ? "Checking…" : "Check this code"}
                    </Button>
                    <Link
                      className="cs-link"
                      to={`/verify/${passport.verification_code}`}
                    >
                      {t("verifyPage.openPublic")}
                      <ExternalLink aria-hidden="true" focusable="false" size={14} />
                    </Link>
                    <p className="cs-passport__check-result" role="status">
                      {check.state === "matched"
                        ? `Matches a recorded decision: band ${check.result.band?.label ?? "—"}, model ${check.result.model_version}.`
                        : check.state === "failed"
                          ? check.message
                          : ""}
                    </p>
                  </div>
                </div>
                <div className="cs-passport__qr">
                  <QrCard url={verifyUrlFor(passport.verification_code)} caption={t("verifyPage.scanQr")} showUrl={false} />
                </div>
              </section>

              <footer className="cs-passport__foot">
                Synthetic demonstration data. This passport is not a real credit decision, an offer of
                credit, or a guarantee of any outcome.
              </footer>
            </article>
          )}
        </>
      )}
    </div>
  );
}
