import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { api, formatFeature, pct, type ApplicantDetail, type ApplicantSummary } from "../../api";
import { ACTION_LABEL, type OfficerAction, type Pending } from "../../lib/officer";
import { m, presets, useReducedMotionSafe, Crossfade } from "../../motion";
import { useTranslation } from "react-i18next";
import { Badge, Button, Skeleton, SyntheticStrip, WaterfallChart } from "../ui";
import { ProgressRing } from "./ProgressRing";
import { ReasonPicker } from "./ReasonPicker";
import type { OfficerTask } from "./useDeferredActions";
import { caseLabel } from "../../lib/ids";

const KEY_ACTION: Record<string, OfficerAction> = { "1": "approve", "2": "decline", "3": "escalate" };

export interface ReviewModeProps {
  /** The refer backlog when review mode opened (order kept while it is open). */
  cases: ApplicantSummary[];
  pending: Pending<OfficerTask>[];
  /** Cases already acted on in this session (written, or still inside the undo window). */
  acted: Map<string, OfficerAction>;
  onAct: (row: ApplicantSummary, action: OfficerAction, reason: string) => void;
  onUndoLast: () => void;
  onExit: () => void;
}

/**
 * Full-screen focus over the refer backlog: one case at a time with its reasons. j/k move;
 * 1 approve, 2 decline, 3 escalate, each through a reason template; u undoes the newest
 * action inside its 10 s window; Esc leaves. The ring shows how much of the backlog is done.
 */
export function ReviewMode({ cases, pending, acted, onAct, onUndoLast, onExit }: ReviewModeProps) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  const [picking, setPicking] = useState<OfficerAction | null>(null);
  const [detail, setDetail] = useState<{ id: string; value: ApplicantDetail | null; error?: string } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotionSafe();
  const current = cases[index] ?? null;
  const done = useMemo(() => cases.filter((c) => acted.has(c.applicant_id)).length, [cases, acted]);
  const pendingIds = useMemo(() => new Set(pending.flatMap((p) => p.payload.cases.map((c) => c.id))), [pending]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    root.current?.focus();
    document.documentElement.setAttribute("data-review-mode", "on");
    return () => {
      document.documentElement.removeAttribute("data-review-mode");
      previous?.focus?.();
    };
  }, []);

  useEffect(() => {
    if (!current) return;
    let alive = true;
    const id = current.applicant_id;
    setDetail((d) => (d?.id === id ? d : { id, value: null }));
    api.applicant(id).then(
      (value) => alive && setDetail({ id, value }),
      (cause: unknown) => alive && setDetail({ id, value: null, error: cause instanceof Error ? cause.message : "Not loaded" }),
    );
    return () => {
      alive = false;
    };
  }, [current]);

  // Keys live on the overlay itself, so the queue's own shortcuts never see them.
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (picking) return; // the picker handles its own keys
    const key = event.key;
    if (key === "j" || key === "ArrowDown") {
      event.preventDefault();
      setIndex((i) => Math.min(cases.length - 1, i + 1));
    } else if (key === "k" || key === "ArrowUp") {
      event.preventDefault();
      setIndex((i) => Math.max(0, i - 1));
    } else if (KEY_ACTION[key] && current && !acted.has(current.applicant_id)) {
      event.preventDefault();
      setPicking(KEY_ACTION[key]);
    } else if (key === "u") {
      event.preventDefault();
      onUndoLast();
    } else if (key === "Escape") {
      event.preventDefault();
      onExit();
    } else if (key === "Tab") {
      // Focus stays inside the overlay.
      const focusable = root.current?.querySelectorAll<HTMLElement>("button:not([disabled])");
      if (!focusable?.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  }

  function pick(reason: string) {
    if (!current || !picking) return;
    onAct(current, picking, reason);
    setPicking(null);
    // Next case not yet acted on, after this one.
    const next = cases.findIndex((c, i) => i > index && !acted.has(c.applicant_id) && c.applicant_id !== current.applicant_id);
    if (next >= 0) setIndex(next);
    root.current?.focus();
  }

  const state = current ? acted.get(current.applicant_id) : undefined;
  const latest = detail?.id === current?.applicant_id ? (() => { const h = detail?.value?.history; return h && h.length ? h[h.length - 1] : null; })() : null;

  return (
    <m.div
      ref={root}
      className="cs-review"
      role="dialog"
      aria-modal="true"
      aria-label="Review mode"
      tabIndex={-1}
      onKeyDown={onKeyDown}
      variants={presets.crossfade}
      initial={reduced ? false : "hidden"}
      animate="shown"
      exit="exit"
    >
      <SyntheticStrip className="cs-demo-strip" icon={false}>
        {t("appNav.strip")}
      </SyntheticStrip>
      <header className="cs-review__head">
        <div>
          <p className="cs-eyebrow">Officer · Review mode</p>
          <h2 className="cs-review__title">Refer backlog</h2>
          <p className="cs-caption">
            <kbd className="cs-kbd">j</kbd>/<kbd className="cs-kbd">k</kbd> move · <kbd className="cs-kbd">1</kbd> approve ·{" "}
            <kbd className="cs-kbd">2</kbd> decline · <kbd className="cs-kbd">3</kbd> escalate · <kbd className="cs-kbd">u</kbd> undo ·{" "}
            <kbd className="cs-kbd">Esc</kbd> leave
          </p>
        </div>
        <ProgressRing done={done} total={cases.length} label="Refer backlog reviewed" />
        <Button variant="ghost" onClick={onExit} aria-label="Leave review mode">
          <X aria-hidden="true" focusable="false" size={18} />
        </Button>
      </header>

      {current ? (
        <div className="cs-review__body">
          <nav className="cs-review__rail" aria-label="Backlog position">
            <Button variant="ghost" size="sm" onClick={() => setIndex((i) => Math.max(0, i - 1))} disabled={index === 0} aria-label="Previous case">
              <ChevronUp aria-hidden="true" focusable="false" size={16} />
            </Button>
            <span className="cs-review__pos" aria-live="polite">
              Case {index + 1} of {cases.length}
            </span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setIndex((i) => Math.min(cases.length - 1, i + 1))}
              disabled={index >= cases.length - 1}
              aria-label="Next case"
            >
              <ChevronDown aria-hidden="true" focusable="false" size={16} />
            </Button>
          </nav>

          <section className="cs-review__case" aria-label={`Case ${current.reference ?? current.applicant_id}`} data-case={current.applicant_id}>
            <div className="cs-review__casehead">
              <div>
                <h3 className="cs-review__ref">{caseLabel(current.reference, current.applicant_id)}</h3>
                <p className="cs-caption">
                  #{current.applicant_id} · P(repay) {pct(current.latest?.probability)} · {current.latest?.model_version ?? "—"}
                </p>
              </div>
              {state ? (
                <span className={`cs-review__state cs-review__state--${state}`} data-state={state}>
                  {ACTION_LABEL[state]}
                  {pendingIds.has(current.applicant_id) ? " · saving in a moment" : " · saved"}
                </span>
              ) : (
                <Badge status="refer" />
              )}
            </div>

            <Crossfade id={latest ? `ready-${current.applicant_id}` : detail?.error ? "error" : "loading"}>
              {latest ? (
                <div className="cs-review__reasons">
                  <WaterfallChart
                    contributions={latest.explanation.contributions.map((c) => ({ label: c.label, points: c.shap }))}
                    start={latest.explanation.base_value}
                    caption="How each factor moved the model margin (log-odds)"
                    startLabel="Average applicant"
                    endLabel="This applicant"
                    maxSteps={6}
                  />
                  <dl className="cs-review__facts">
                    {latest.explanation.contributions.slice(0, 4).map((c) => (
                      <div key={c.feature}>
                        <dt>{c.label}</dt>
                        <dd>{formatFeature(c.feature, c.value)}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ) : detail?.error ? (
                <p className="cs-case__error" role="alert">
                  This case did not load: {detail.error}
                </p>
              ) : (
                <div className="cs-review__skeleton" role="status" aria-label="Loading the case">
                  <Skeleton height={220} />
                </div>
              )}
            </Crossfade>

            {picking ? (
              <ReasonPicker action={picking} onPick={pick} onCancel={() => { setPicking(null); root.current?.focus(); }} />
            ) : (
              <div className="cs-review__actions">
                <Button onClick={() => setPicking("approve")} disabled={!!state}>
                  <kbd className="cs-kbd">1</kbd> Approve
                </Button>
                <Button variant="danger" onClick={() => setPicking("decline")} disabled={!!state}>
                  <kbd className="cs-kbd">2</kbd> Decline
                </Button>
                <Button variant="secondary" onClick={() => setPicking("escalate")} disabled={!!state}>
                  <kbd className="cs-kbd">3</kbd> Escalate
                </Button>
              </div>
            )}
          </section>
        </div>
      ) : (
        <div className="cs-review__empty">
          <p className="cs-review__ref">No refers waiting</p>
          <p className="cs-caption">The refer backlog is clear. Leave review mode with Esc.</p>
        </div>
      )}
    </m.div>
  );
}
