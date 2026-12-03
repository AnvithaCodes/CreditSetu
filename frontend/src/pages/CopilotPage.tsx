import { ArrowLeft } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { CardListen } from "../components/applicant/CardListen";
import { AskSetuPanel, type AskMode } from "../components/assistant/AskSetuPanel";
import { Button } from "../components/ui";
import { readAlong } from "../lib/speech";
import { useMyApplication } from "../lib/useMyApplication";
import "../platform/platform.css";

/**
 * Ask Setu as a full page (`/copilot`): the same two modes as the launcher (My result, Rules),
 * with a Back button to the page the applicant came from. `?mode=credit` opens "My result".
 */
export function CopilotPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const { session } = useMyApplication();
  const from = (location.state as { from?: string } | null)?.from;
  const [params, setParams] = useSearchParams();
  const mode: AskMode = params.get("mode") === "credit" ? "result" : "rules";

  function goBack() {
    const safe = from && /^\/(?![\\/])/.test(from) && !/^\/(?:copilot|regulatory)(?:[/?#]|$)/.test(from);
    navigate(safe ? from : "/home");
  }

  function choose(next: AskMode) {
    setParams(next === "result" ? {mode:"credit"} : {}, {replace:true,state:location.state});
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
            <h1 className="cs-copilot-page__title">{t("askSetu.name")}</h1>
          </div>
        </div>
        <CardListen id="copilot-workspace-card" text={introText} />
      </div>
      <div id="copilot-workspace-card">
        <AskSetuPanel modes={["result", "rules"]} mode={mode} onModeChange={choose} layout="page" />
      </div>
    </div>
  );
}
