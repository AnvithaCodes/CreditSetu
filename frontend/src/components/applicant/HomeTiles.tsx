import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { ArrowRight, Landmark, ListChecks, MessageSquareText, ReceiptText, RefreshCw, ShieldCheck, Smartphone, TrendingUp } from "lucide-react";
import { api, type DataSource, type DataSourceSync } from "../../api";
import { formatDay, formatDayTime } from "../../lib/format";
import { readAlong } from "../../lib/speech";
import { Button, Pill, Skeleton } from "../ui";
import { CardListen } from "./CardListen";

const SOURCE_ICON = { upi: Landmark, recharge: Smartphone, gst: ReceiptText } as const;

type SyncState = { status: "idle" } | { status: "busy" } | { status: "done"; result: DataSourceSync } | { status: "failed" };

/**
 * Home: where the application's data comes from (GET /api/me/data-sources), each with a Sync
 * that re-checks the source (POST /api/me/data-sources/sync). The demo's sources are synthetic
 * and captured once, so a sync honestly reports "no new records" with the time it checked.
 */
export function DataSourcesTile() {
  const { t, i18n } = useTranslation();
  const [sources, setSources] = useState<{ state: "loading" | "ready" | "error"; value: DataSource[] }>({ state: "loading", value: [] });
  const [sync, setSync] = useState<Record<string, SyncState>>({});

  useEffect(() => {
    let alive = true;
    api.myDataSources().then(
      (value) => alive && setSources({ state: "ready", value }),
      () => alive && setSources({ state: "error", value: [] }),
    );
    return () => {
      alive = false;
    };
  }, []);

  async function run(id: DataSource["id"]) {
    setSync((s) => ({ ...s, [id]: { status: "busy" } }));
    try {
      const result = await api.syncDataSource(id);
      setSync((s) => ({ ...s, [id]: { status: "done", result } }));
    } catch {
      setSync((s) => ({ ...s, [id]: { status: "failed" } }));
    }
  }

  return (
    <>
      <div className="cs-tile__head">
        <h2 className="cs-tile__title" id="tile-sources">
          {t("home.sourcesTitle")}
        </h2>
        {sources.state !== "loading" ? (
          <CardListen
            id="sources"
            text={readAlong([
              `${t("home.sourcesTitle")}.`,
              sources.state === "error" ? t("consentPage.sourcesError") : "",
              ...sources.value.map(
                (source) =>
                  `${t(`sources.${source.id}.name`)}: ${
                    source.in_use ? t("home.sourceCaptured", { date: formatDay(source.last_sync, i18n.language) }) : t("home.syncPaused")
                  }.`,
              ),
            ])}
          />
        ) : null}
      </div>
      {sources.state === "loading" ? (
        <Skeleton height={168} />
      ) : sources.state === "error" ? (
        <p className="cs-tile__note" role="status">
          {t("consentPage.sourcesError")}
        </p>
      ) : (
        <ul className="cs-sources">
          {sources.value.map((source) => {
            const Icon = SOURCE_ICON[source.id];
            const state = sync[source.id] ?? { status: "idle" };
            return (
              <li className="cs-sources__item" key={source.id}>
                <span className="cs-sources__icon" aria-hidden="true">
                  <Icon size={18} />
                </span>
                <span className="cs-sources__text">
                  <span className="cs-sources__name">{t(`sources.${source.id}.name`)}</span>
                  <span className="cs-sources__meta">
                    {t("home.sourceCaptured", { date: formatDay(source.last_sync, i18n.language) })}
                  </span>
                  <span className="cs-sources__status" role="status">
                    {!source.in_use
                      ? t("home.syncPaused")
                      : state.status === "done"
                        ? t("home.syncDone", { time: formatDayTime(state.result.checked_at, i18n.language) })
                        : state.status === "failed"
                          ? t("home.syncFailed")
                          : ""}
                  </span>
                </span>
                {source.in_use ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={state.status === "busy"}
                    aria-label={`${t("home.sync")}: ${t(`sources.${source.id}.name`)}`}
                    onClick={() => void run(source.id)}
                  >
                    <RefreshCw aria-hidden="true" focusable="false" size={14} className={state.status === "busy" ? "cs-spin" : undefined} />
                    {state.status === "busy" ? t("home.syncing") : t("home.sync")}
                  </Button>
                ) : (
                  <Pill>{t("consentPage.paused")}</Pill>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

/** Home: the four things applicants most often do next. */
export function QuickActionsTile() {
  const { t } = useTranslation();
  const actions = [
    { to: "/tracking", label: t("home.quickTrack"), Icon: ListChecks },
    { to: "/improve", label: t("home.quickImprove"), Icon: TrendingUp },
    { to: "/consent", label: t("home.quickConsent"), Icon: ShieldCheck },
    { to: "/help#help-review", label: t("home.quickReview"), Icon: MessageSquareText },
  ];
  return (
    <>
      <div className="cs-tile__head">
        <h2 className="cs-tile__title" id="tile-quick">
          {t("home.quickTitle")}
        </h2>
      </div>
      <ul className="cs-quick">
        {actions.map(({ to, label, Icon }) => (
          <li key={to}>
            <Link className="cs-quick__action" to={to}>
              <span className="cs-quick__icon" aria-hidden="true">
                <Icon size={18} />
              </span>
              <span>{label}</span>
              <ArrowRight className="cs-quick__go" aria-hidden="true" focusable="false" size={16} />
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
