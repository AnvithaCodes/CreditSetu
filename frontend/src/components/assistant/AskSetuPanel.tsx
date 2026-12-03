import { lazy, Suspense, useId, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Skeleton } from "../ui";
import { SetuCopilot } from "./SetuCopilot";

const Regulatory = lazy(() => import("../../platform/RegulatoryChat"));

export type AskMode = "result" | "rules";

/**
 * Ask Setu: one assistant with two modes. "My result" is the application assistant (the
 * applicant's own decision, reasons and recourse); "Rules" answers from official RBI / DPDP
 * clauses with citations. Each mode keeps its own conversation: a mode is mounted the first
 * time it is opened and then only hidden, never unmounted.
 */
export function AskSetuPanel({
  modes,
  mode,
  onModeChange,
  layout,
  onCloseDrawer,
}: {
  modes: AskMode[];
  mode: AskMode;
  onModeChange: (mode: AskMode) => void;
  layout: "drawer" | "page";
  onCloseDrawer?: () => void;
}) {
  const { t } = useTranslation();
  const base = useId();
  const [visited, setVisited] = useState<Set<AskMode>>(() => new Set([mode]));
  if (!visited.has(mode)) setVisited(new Set([...visited, mode]));
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const label: Record<AskMode, string> = { result: t("appNav.result"), rules: t("askSetu.rules") };

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = modes.indexOf(mode);
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = modes[(index + step + modes.length) % modes.length];
    onModeChange(next);
    tabs.current[modes.indexOf(next)]?.focus();
  }

  return (
    <div className={`cs-asksetu-panel cs-asksetu-panel--${layout}`}>
      <p className="cs-asksetu-panel__intro">{t("askSetu.intro")}</p>
      {modes.length > 1 ? (
        <div className="cs-tabs__list cs-asksetu-panel__modes" role="tablist" aria-label={t("askSetu.modes")} onKeyDown={onKeyDown}>
          {modes.map((item, index) => (
            <button
              key={item}
              ref={(node) => {
                tabs.current[index] = node;
              }}
              id={`${base}-tab-${item}`}
              type="button"
              role="tab"
              className="cs-tab"
              aria-selected={item === mode}
              aria-controls={`${base}-panel-${item}`}
              tabIndex={item === mode ? 0 : -1}
              onClick={() => onModeChange(item)}
            >
              {label[item]}
            </button>
          ))}
        </div>
      ) : null}
      {modes.map((item) =>
        visited.has(item) ? (
          <section
            key={item}
            id={`${base}-panel-${item}`}
            role={modes.length > 1 ? "tabpanel" : undefined}
            aria-labelledby={modes.length > 1 ? `${base}-tab-${item}` : undefined}
            aria-label={modes.length > 1 ? undefined : label[item]}
            hidden={item !== mode}
            className={item === "rules" ? "plat-shell cs-asksetu-panel__rules" : "cs-asksetu-panel__result"}
          >
            {item === "result" ? (
              <SetuCopilot layout={layout === "page" ? "workspace" : "drawer"} onCloseDrawer={onCloseDrawer} />
            ) : (
              <Suspense fallback={<Skeleton height={240} />}>
                <Regulatory embedded voiceActive={item === mode} />
              </Suspense>
            )}
          </section>
        ) : null,
      )}
    </div>
  );
}
