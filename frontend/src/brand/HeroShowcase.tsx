import { PassportCard } from "./PassportCard";
import { LiveStrip } from "../landing/LiveStrip";
import { SAMPLE_HOLDER, type LandingData } from "../landing/useLandingData";

/**
 * The hero's right-hand side on the landing and the sign-in pages: a SAMPLE Credit Passport
 * (scored by the served model from a synthetic bundle sample; nobody's real application) as a
 * bank card, with the live figures floating beside it as glass chips. Every value comes from
 * the public API (GET /api/public/landing).
 */
export function HeroShowcase({ data, className }: { data: LandingData; className?: string }) {
  return (
    <div className={`cs-showcase-wrap ${className ?? ""}`.trim()}>
    <div className="cs-showcase">
      <PassportCard passport={data.passport} holder={SAMPLE_HOLDER} className="cs-showcase__card" />
      <LiveStrip
        className="cs-showcase__chips"
        variant="chips"
        summary={data.summary}
        claims={data.claims}
        live={data.live}
        onRetry={data.retry}
      />
    </div>
    </div>
  );
}
