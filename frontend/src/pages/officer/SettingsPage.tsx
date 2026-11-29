import { useEffect, useState } from "react";
import { api, pct, type ModelCard } from "../../api";
import { Card, EmptyState, Skeleton } from "../../components/ui";
import { useAuth } from "../../auth";

type Phase = "loading" | "error" | "ready";

/**
 * Officer settings: the live policy thresholds plus console preferences.
 *
 * The served thresholds are read from `card.thresholds`, which the scoring
 * service overlays on every request. `card.decision_policy` is the training-time
 * snapshot, so it is shown only as context — never used for the live numbers.
 */
export function SettingsPage() {
  const [phase, setPhase] = useState<Phase>("loading");
  const [error, setError] = useState("");
  const [card, setCard] = useState<ModelCard | null>(null);
  const { session } = useAuth();

  useEffect(() => {
    let alive = true;
    api
      .modelCard()
      .then((value) => {
        if (!alive) return;
        setCard(value);
        setPhase("ready");
      })
      .catch((cause: unknown) => {
        if (!alive) return;
        setError(cause instanceof Error ? cause.message : "Could not load the model card.");
        setPhase("error");
      });
    return () => {
      alive = false;
    };
  }, []);


  const live = card?.thresholds;
  const snapshot = card?.decision_policy;
  const snapshotDiffers =
    live &&
    snapshot &&
    (Math.abs(live.approve - snapshot.approve_threshold) > 0.00005 ||
      Math.abs(live.refer - snapshot.refer_threshold) > 0.00005);

  return (
    <div className="cs-page cs-settings">
      <header className="cs-page__head">
        <div>
          <p className="cs-eyebrow">Officer · Governance</p>
          <h1>Settings</h1>
          <p className="cs-lede">
            The live decision policy, the served model and your console preferences. Thresholds are
            fixed at training time and snapshotted into every decision and override.
          </p>
        </div>
      </header>

      {phase === "loading" ? (
        <div className="cs-settings__grid" role="status" aria-label="Loading settings">
          <Skeleton height={220} />
          <Skeleton height={220} />
        </div>
      ) : phase === "error" || !card ? (
        <EmptyState
          title="Settings could not load"
          description={error || "The model card is unavailable."}
        />
      ) : (
        <div className="cs-settings__grid">
          <div className="cs-settings__main">
            <Card title="Decision policy">
              <p className="cs-settings__intro">
                These are the thresholds the service is applying right now. They are read from the
                live model card (<code>thresholds</code>), not from the training snapshot.
              </p>

              <div className="cs-settings__thresholds">
                <div className="cs-settings__threshold">
                  <p className="cs-settings__threshold-label">Approve at</p>
                  <p className="cs-settings__threshold-value">{pct(live?.approve)}</p>
                  <p className="cs-settings__threshold-note">
                    P(repay) at or above this line is approved automatically.
                  </p>
                </div>
                <div className="cs-settings__threshold">
                  <p className="cs-settings__threshold-label">Refer at</p>
                  <p className="cs-settings__threshold-value">{pct(live?.refer)}</p>
                  <p className="cs-settings__threshold-note">
                    Between this line and approval, the case is sent to an officer.
                  </p>
                </div>
              </div>

              <dl className="cs-settings__facts">
                <div>
                  <dt>Rule</dt>
                  <dd>{snapshot?.rule ?? "APPROVE / REFER / REJECT on calibrated P(repay)."}</dd>
                </div>
                <div>
                  <dt>Derivation</dt>
                  <dd>{snapshot?.derivation ?? "Quantile-derived at training time."}</dd>
                </div>
              </dl>

              {snapshotDiffers ? (
                <p className="cs-settings__note">
                  The training snapshot differs from the live policy (approve{" "}
                  {pct(snapshot?.approve_threshold)}, refer {pct(snapshot?.refer_threshold)}). The
                  live numbers above are the ones in force.
                </p>
              ) : null}
            </Card>

            <Card title="Console">
              <dl className="cs-settings__account">
                <dt>Signed in as</dt>
                <dd>
                  {session?.name ?? "—"} · <span className="cs-mono">{session?.employeeId ?? "—"}</span>
                </dd>
              </dl>
              <p className="cs-field__hint">
                Every override, note and case view is recorded in the ledger under this employee ID, taken
                from your session. It cannot be typed in or changed here.
              </p>
              <p className="cs-settings__note">
                Table density, text size, language and voice live in the accessibility and language
                menus in the top bar.
              </p>
            </Card>
          </div>

          <div className="cs-settings__side">
            <Card title="Served model">
              <dl className="cs-settings__facts">
                <div>
                  <dt>Version</dt>
                  <dd className="cs-settings__mono">{card.model_version}</dd>
                </div>
                <div>
                  <dt>Family</dt>
                  <dd>{card.model?.family ?? "—"}</dd>
                </div>
                <div>
                  <dt>Calibration</dt>
                  <dd>{card.model?.calibration ?? "—"}</dd>
                </div>
                <div>
                  <dt>Trained</dt>
                  <dd>{card.trained_at ? card.trained_at.slice(0, 10) : "—"}</dd>
                </div>
                <div>
                  <dt>Test decision mix</dt>
                  <dd>
                    {Object.entries(card.test_metrics?.decision_mix_test ?? {})
                      .map(([key, value]) => `${key} ${(value * 100).toFixed(0)}%`)
                      .join(" · ") || "—"}
                  </dd>
                </div>
              </dl>
              <p className="cs-settings__note">
                A decision stores the thresholds and model version in force, so historical cases
                stay reproducible after retraining.
              </p>
            </Card>

            <Card title="Inputs the model reads">
              <table className="cs-settings__table">
                <caption className="cs-sr-only">Model input features and their ranges</caption>
                <thead>
                  <tr>
                    <th scope="col">Feature</th>
                    <th scope="col">Direction</th>
                    <th scope="col">Range</th>
                  </tr>
                </thead>
                <tbody>
                  {(card.features ?? []).map((feature) => (
                    <tr key={feature.feature}>
                      <th scope="row">{feature.label}</th>
                      <td>
                        {feature.direction > 0
                          ? "Higher helps"
                          : feature.direction < 0
                            ? "Lower helps"
                            : "—"}
                      </td>
                      <td>
                        {feature.min}–{feature.max}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
