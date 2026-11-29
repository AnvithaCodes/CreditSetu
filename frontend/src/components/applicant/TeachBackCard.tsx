import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { CheckCircle2, HelpCircle } from "lucide-react";
import { api, type ScoreResponse, type TeachbackResponse } from "../../api";
import { Button } from "../ui";
import { CardListen } from "./CardListen";
import { readAlong } from "../../lib/speech";

type Q1 = "approved" | "review" | "below";
type Q2 = "estimate_only" | "guaranteed" | "unsure";

export interface TeachBackCardProps {
  score: ScoreResponse;
}

/**
 * Teach-back: two plain comprehension questions after the result to confirm understanding.
 * Sends anonymised correctness per language (never PII / user id) to POST /api/me/teachback.
 */
export function TeachBackCard({ score }: TeachBackCardProps) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language || "en";
  const [q1, setQ1] = useState<Q1 | "">("");
  const [q2, setQ2] = useState<Q2 | "">("");
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<TeachbackResponse | null>(null);

  const expectedQ1: Q1 =
    score.decision === "APPROVE" ? "approved" : score.decision === "REFER" ? "review" : "below";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!q1 || !q2 || busy) return;
    setBusy(true);
    try {
      const res = await api.recordTeachback({ language: lang, q1_choice: q1, q2_choice: q2 });
      setOutcome(res);
    } catch {
      const q1Ok = q1 === expectedQ1;
      const q2Ok = q2 === "estimate_only";
      setOutcome({
        recorded: false,
        q1_correct: q1Ok,
        q2_correct: q2Ok,
        all_correct: q1Ok && q2Ok,
        expected_q1: expectedQ1,
        expected_q2: "estimate_only",
      });
    } finally {
      setBusy(false);
    }
  }

  const readText = readAlong([
    `${t("teachback.title")}.`,
    t("teachback.lede"),
    t("teachback.q1"),
    t("teachback.q2"),
  ]);

  return (
    <section
      className="cs-card cs-teachback"
      id="result-teachback"
      data-source-target="teachback"
      aria-labelledby="teachback-title"
    >
      <div className="cs-tile__head">
        <h2 className="cs-tile__title" id="teachback-title">
          <HelpCircle aria-hidden="true" focusable="false" size={18} className="cs-inline-icon" />{" "}
          {t("teachback.title")}
        </h2>
        <CardListen id="result-teachback" text={readText} />
      </div>
      <p className="cs-tile__note">{t("teachback.lede")}</p>

      <form className="cs-teachback__form" onSubmit={(e) => void submit(e)}>
        <fieldset className="cs-teachback__fieldset">
          <legend className="cs-teachback__legend">{t("teachback.q1")}</legend>
          <div className="cs-teachback__options">
            {(["approved", "review", "below"] as const).map((opt) => (
              <label key={opt} className="cs-teachback__option">
                <input
                  type="radio"
                  name="teachback-q1"
                  value={opt}
                  checked={q1 === opt}
                  onChange={() => setQ1(opt)}
                />
                <span>{t(`teachback.q1Options.${opt}`)}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="cs-teachback__fieldset">
          <legend className="cs-teachback__legend">{t("teachback.q2")}</legend>
          <div className="cs-teachback__options">
            {(["estimate_only", "guaranteed", "unsure"] as const).map((opt) => (
              <label key={opt} className="cs-teachback__option">
                <input
                  type="radio"
                  name="teachback-q2"
                  value={opt}
                  checked={q2 === opt}
                  onChange={() => setQ2(opt)}
                />
                <span>{t(`teachback.q2Options.${opt}`)}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="cs-teachback__actions">
          <Button type="submit" size="sm" disabled={!q1 || !q2 || busy}>
            <CheckCircle2 aria-hidden="true" focusable="false" size={15} />
            {busy ? t("teachback.saving") : t("teachback.submit")}
          </Button>
          <span className="cs-caption">{t("teachback.privacyNote")}</span>
        </div>
      </form>

      {outcome ? (
        <div
          className={`cs-teachback__feedback ${outcome.all_correct ? "cs-teachback__feedback--ok" : "cs-teachback__feedback--guide"}`}
          role="status"
        >
          <p className="cs-teachback__feedback-head">
            {outcome.all_correct ? t("teachback.allCorrect") : t("teachback.needsClarification")}
          </p>
          <p>
            {outcome.q1_correct
              ? t("teachback.q1Correct")
              : t(`teachback.q1Explain.${outcome.expected_q1}`)}
          </p>
          <p>
            {outcome.q2_correct ? t("teachback.q2Correct") : t("teachback.q2Explain")}
          </p>
        </div>
      ) : null}
    </section>
  );
}
