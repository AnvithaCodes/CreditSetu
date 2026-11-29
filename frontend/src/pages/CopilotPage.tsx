import { lazy, Suspense, useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { CardListen } from "../components/applicant/CardListen";
import { SetuCopilot } from "../components/assistant/SetuCopilot";
import { Button, Skeleton } from "../components/ui";
import { readAlong } from "../lib/speech";
import { useMyApplication } from "../lib/useMyApplication";
import "../platform/platform.css";

const Regulatory = lazy(() => import("../platform/RegulatoryChat"));
type Mode = "credit" | "regulatory";


/**
 * Full-tab / full-page Setu Copilot workspace (`/copilot`) with an explicit Back button
 * returning to the page the applicant opened the assistant from.
 */
export function CopilotPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const { session } = useMyApplication();
  const from = (location.state as { from?: string } | null)?.from;
  const [params, setParams] = useSearchParams();
  const mode: Mode = params.get("mode") === "credit" ? "credit" : "regulatory";
  const [visited, setVisited] = useState<Set<Mode>>(() => new Set([mode]));
  useEffect(() => {
    setVisited(previous => previous.has(mode) ? previous : new Set([...previous, mode]));
  }, [mode]);

  function goBack() {
    const safe = from && /^\/(?![\\/])/.test(from) && !/^\/(?:copilot|regulatory)(?:[/?#]|$)/.test(from);
    navigate(safe ? from : "/home");
  }

  function choose(next: Mode) {
    setParams(next === "credit" ? {mode:"credit"} : {}, {replace:true,state:location.state});
  }

  const introText = readAlong([`${t("copilot.name")}.`, t("copilot.welcome"), t("copilot.safetyNote")]);

  return (
    <div className="cs-page cs-copilot-page">
      <div className="cs-copilot-page__bar">
        <div className="cs-copilot-page__left">
          <Button type="button" variant="secondary" size="sm" onClick={goBack}>
            <ArrowLeft aria-hidden="true" focusable="false" size={16} />
            {t("copilot.back")}
          </Button>
          <div>
            <p className="cs-eyebrow">{session?.name ?? t("home.eyebrow")}</p>
            <h1 className="cs-copilot-page__title">{t("platformNav.chat")}</h1>
          </div>
        </div>
        <CardListen id="copilot-workspace-card" text={introText} />
      </div>

      <div className="plat-shell">
        <div className="plat-segments" role="group" aria-label="Assistant modes">
          <button type="button" aria-pressed={mode === "regulatory"} onClick={()=>choose("regulatory")}>{t("platformNav.chat")}</button>
          <button type="button" aria-pressed={mode === "credit"} onClick={()=>choose("credit")}>Application assistant</button>
        </div>
        <p className="plat-muted">Get help with your application or look up official lending rules and citations. Each mode keeps its own conversation history.</p>
      </div>

      {(mode === "credit" || visited.has("credit")) && (
        <section className="cs-card cs-copilot-page__card" id="copilot-workspace-card"
          aria-label="Application assistant" hidden={mode !== "credit"}>
          <SetuCopilot layout="workspace" />
        </section>
      )}
      {(mode === "regulatory" || visited.has("regulatory")) && (
        <section className="plat-shell cs-copilot-regulatory" aria-label={t("platformNav.chat")} hidden={mode !== "regulatory"}>
          <Suspense fallback={<Skeleton height={240} />}>
            <Regulatory embedded voiceActive={mode === "regulatory"} />
          </Suspense>
        </section>
      )}
    </div>
  );
}
