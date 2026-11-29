import { useRef, type PointerEvent } from "react";
import type { CreditPassport, Decision, SamplePassport } from "../api";
import { SetuMark } from "../design/logo";
import { m, SPRING, useMotionValue, useReducedMotionSafe, useSpring, useTransform } from "../motion";

/** The card's state line: never a promise, never one exact number. */
const STATE: Record<Decision, string> = {
  APPROVE: "Above the approval line",
  REFER: "With an officer for review",
  REJECT: "Below the review line",
};

/** Short form for the pill on the card. */
const STATE_SHORT: Record<Decision, string> = {
  APPROVE: "Above the line",
  REFER: "In review",
  REJECT: "Below the line",
};

/** A real passport (the applicant's own) or the landing's sample (no verification code: it
 *  was never issued to anyone). */
export type PassportLike = CreditPassport | SamplePassport;
export type PassportLoad = { state: "loading" } | { state: "ready"; value: PassportLike } | { state: "error" };

/** "c7850830fbf8948b…" -> "C785 0830 FBF8 948B": the verification code, card-number style. */
export function codeGroups(code: string, groups = 4): string {
  return (code.slice(0, groups * 4).toUpperCase().match(/.{1,4}/g) ?? []).join(" ");
}

/** The honest range in whole percent ("71–78%"); the passport API only ever sends a range. */
export function rangeText(passport: Pick<PassportLike, "probability_range">): string | null {
  const r = passport.probability_range;
  return r ? `${Math.round(r.low * 100)}–${Math.round(r.high * 100)}%` : null;
}

/**
 * The Credit Passport as a bank card: gradient (--card-1..3, --on-card checked against every
 * stop), the 95% repayment range, where the decision stands, the holder and the passport's
 * real verification code. Tilts toward the pointer (transform only, at most --card-tilt) with
 * a light sweep, and floats gently at rest; both are off under reduced motion.
 */
export function PassportCard({
  passport,
  holder,
  className,
  label = "Sample Credit Passport",
}: {
  passport: PassportLoad;
  holder: string;
  className?: string;
  label?: string;
}) {
  const reduced = useReducedMotionSafe();
  const box = useRef<HTMLDivElement>(null);
  const tiltX = useMotionValue(0);
  const tiltY = useMotionValue(0);
  const rotateX = useSpring(tiltX, SPRING.gentle);
  const rotateY = useSpring(tiltY, SPRING.gentle);
  const shine = useTransform(rotateY, [-10, 10], ["-35%", "35%"]);
  // The light only catches the card while it tilts: invisible at rest.
  const shineOpacity = useTransform(rotateY, [-6, 0, 6], [1, 0, 1]);

  const tilt = typeof document !== "undefined" ? parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--card-tilt")) || 8 : 8;

  function onMove(event: PointerEvent<HTMLDivElement>) {
    if (reduced || !box.current) return;
    const rect = box.current.getBoundingClientRect();
    const px = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    const py = ((event.clientY - rect.top) / rect.height) * 2 - 1;
    tiltY.set(px * tilt);
    tiltX.set(-py * tilt);
  }

  function onLeave() {
    tiltX.set(0);
    tiltY.set(0);
  }

  const ready = passport.state === "ready" ? passport.value : null;
  const range = ready ? rangeText(ready) : null;
  const summary = ready
    ? `${label} for ${holder}: repayment likelihood ${range ? `about ${range}` : "not yet estimated"}, ${STATE[ready.decision].toLowerCase()}. ${ready.verification_code ? `Verification code ${codeGroups(ready.verification_code)}.` : "A sample: never issued, so it has no verification code."}`
    : passport.state === "loading"
      ? `${label}: loading`
      : `${label}: unavailable`;

  return (
    <div className={`cs-passport-card__float ${className ?? ""}`.trim()}>
      <div className="cs-passport-card__stage" ref={box} onPointerMove={onMove} onPointerLeave={onLeave}>
        <m.figure
          className={`cs-passport-card cs-passport-card--${passport.state}`}
          style={reduced ? undefined : { rotateX, rotateY, transformPerspective: 1100 }}
          aria-label={summary}
          role="img"
          data-card-state={passport.state}
        >
          {/* Decorative bridge arch across the card, and the light sweep. */}
          <svg className="cs-passport-card__arch" viewBox="0 0 400 252" aria-hidden="true" focusable="false">
            <path d="M-20 214 Q200 40 420 214" />
            <path d="M-20 232 Q200 78 420 232" />
          </svg>
          {!reduced ? <m.span className="cs-passport-card__shine" style={{ x: shine, opacity: shineOpacity }} aria-hidden="true" /> : null}

          <div className="cs-passport-card__top">
            <span className="cs-passport-card__brand">
              <SetuMark size={30} variant="dark" title="" />
              CreditSetu
            </span>
            <span className="cs-passport-card__kind">Credit Passport</span>
          </div>

          <div className="cs-passport-card__chip" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>

          <div className="cs-passport-card__middle">
            {ready ? (
              <>
                <span className="cs-passport-card__row">
                  <span className="cs-passport-card__range">{range ?? "No range yet"}</span>
                  <span className="cs-passport-card__state">{STATE_SHORT[ready.decision]}</span>
                </span>
                <span className="cs-passport-card__caption">95% repayment range</span>
              </>
            ) : passport.state === "loading" ? (
              <>
                <span className="cs-passport-card__wait cs-passport-card__wait--lg" />
                <span className="cs-passport-card__wait" />
              </>
            ) : (
              <span className="cs-passport-card__caption">Sample passport unavailable right now</span>
            )}
          </div>

          <div className="cs-passport-card__bottom">
            <span className="cs-passport-card__holder">
              <span className="cs-passport-card__label">Holder</span>
              {holder}
            </span>
            <span className="cs-passport-card__code">
              <span className="cs-passport-card__label">Verify</span>
              {ready?.verification_code ? codeGroups(ready.verification_code) : ready ? "Not issued" : "···· ···· ···· ····"}
            </span>
          </div>
        </m.figure>
      </div>
    </div>
  );
}
