import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, BadgeCheck, Scale, ScrollText } from "lucide-react";
import { Pill, SyntheticStrip } from "../../components/ui";
import { SetuMark } from "../../design/logo";
import { AuroraBackdrop } from "../../brand/AuroraBackdrop";
import { HeroShowcase } from "../../brand/HeroShowcase";
import { useLandingData } from "../../landing/useLandingData";
import { useTheme } from "../../theme";
import { hasOnboarded } from "../../onboarding";
import { roleHome } from "../../navigation";
import { NATIVE_BUILD } from "../../lib/platform";
import type { Session } from "../../auth";

const TRUST = [
  { label: "Explainable", Icon: BadgeCheck },
  { label: "Auditable", Icon: ScrollText },
  { label: "Fair-checked", Icon: Scale },
];

/** Where an account goes after signing in: an applicant without an application (or who has
 *  not been through it on this device) into the welcome wizard, everyone else home. */
export function destinationFor(session: Session): string {
  if (session.role !== "applicant") return roleHome(session.role);
  return session.applicationId && hasOnboarded() ? "/home" : "/welcome";
}

/**
 * The sign-in pages (/login, /register, /staff): left, the promise and a SAMPLE Credit
 * Passport with live public figures; right, a glass card with the page's form. The figures
 * come from the public API (no account needed); the synthetic-data strip is always shown.
 */
export function AuthLayout({ titleId, children, strip }: { titleId: string; children: ReactNode; strip: string }) {
  const { theme } = useTheme();
  const data = useLandingData();
  return (
    <div className={`cs-login cs-login--fintech${NATIVE_BUILD ? " cs-login--native" : ""}`}>
      <AuroraBackdrop />

      <section className="cs-login__brand-panel" aria-labelledby="login-headline">
        <Link className="cs-login__brand" to="/">
          <SetuMark size={44} variant={theme === "night" ? "dark" : "light"} title="CreditSetu" />
          <span>
            <span className="cs-brand__name">CreditSetu</span>
            <span className="cs-brand__sub">Decision transparency</span>
          </span>
        </Link>

        <h1 className="cs-login__headline" id="login-headline">
          Credit decisions you can understand.
        </h1>
        <p className="cs-login__sub">See the decision, the reasons behind it, and what you can do next.</p>

        <ul className="cs-login__trust">
          {TRUST.map(({ label, Icon }) => (
            <li key={label}>
              <Pill>
                <Icon aria-hidden="true" focusable="false" size={16} />
                {label}
              </Pill>
            </li>
          ))}
        </ul>

        <HeroShowcase data={data} className="cs-login__showcase" />

        {!NATIVE_BUILD ? (
          <Link className="cs-link cs-login__back" to="/">
            <ArrowLeft aria-hidden="true" focusable="false" size={16} />
            What is CreditSetu?
          </Link>
        ) : null}
      </section>

      <section className="cs-login__panel" aria-labelledby={titleId}>
        <div className="cs-login__card cs-glass">
          {children}
          <SyntheticStrip className="cs-demo-strip cs-login__strip" icon={false}>
            {strip}
          </SyntheticStrip>
        </div>
      </section>
    </div>
  );
}

/** One form error line, announced. */
export function FormError({ message }: { message: string }) {
  return message ? (
    <p className="cs-auth__error" role="alert">
      {message}
    </p>
  ) : null;
}

export function errorText(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}
