import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { RotateCcw } from "lucide-react";
import type { AppPhase } from "../../lib/useMyApplication";
import { Button, EmptyState, Skeleton } from "../ui";
import { PageArt, type PageArtKind } from "./PageArt";

/**
 * Header + the four non-ready states every applicant page shares (loading skeleton, nothing
 * linked, no decision yet, error with retry). `children` renders only when ready.
 */
export function ApplicantPageFrame({
  title,
  lede,
  phase,
  error,
  onRetry,
  name,
  className,
  art,
  children,
}: {
  title: string;
  lede: string;
  phase: AppPhase;
  error?: string;
  onRetry: () => void;
  name?: string | null;
  className?: string;
  art: PageArtKind;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className={`cs-page cs-applicant-page ${className ?? ""}`.trim()}>
      <header className="cs-page__head cs-greet">
        <div>
          <p className="cs-eyebrow">{t("home.eyebrow")}</p>
          <h1>{title}</h1>
          <p className="cs-lede">{lede}</p>
        </div>
        <PageArt kind={art} />
      </header>
      {phase === "loading" ? (
        <div key="loading" className="cs-applicant-page__grid" role="status" aria-label={t("common.loading")}>
          <Skeleton height={280} />
          <Skeleton height={280} />
        </div>
      ) : phase === "unlinked" ? (
        <EmptyState
          title={t("home.unlinkedTitle")}
          description={t("result.unlinkedBody", { name: name ?? t("home.thisAccount") })}
        />
      ) : phase === "empty" ? (
        <EmptyState title={t("result.emptyTitle")} description={t("result.emptyBody")} />
      ) : phase === "error" ? (
        <EmptyState
          title={t("page.errorTitle")}
          description={error || t("home.errorBody")}
          action={
            <Button onClick={onRetry}>
              <RotateCcw aria-hidden="true" focusable="false" size={18} />
              {t("home.tryAgain")}
            </Button>
          }
        />
      ) : (
        children
      )}
    </div>
  );
}
