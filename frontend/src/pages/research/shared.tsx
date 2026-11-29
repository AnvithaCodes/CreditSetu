import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Database } from "lucide-react";
import { api, type ClaimRow, type ModelCard, type Provenance, type ResearchSource, type Results } from "../../api";
import { Button, Card, QuickRunChip } from "../../components/ui";

/* "What this does NOT show" lines are copied verbatim from README.md > "What this does not show". */
export const NOT_SHOW = {
  realBorrowers:
    "That these behavioural features predict repayment for real Indian borrowers. The literature justifies the feature family, not this dataset.",
  proxyGroups: "A fairness finding about any real population. The groups are synthetic proxies.",
  causalRecourse:
    "Causal recourse. Suggestions are feature-space changes, not guaranteed real-world actions.",
  optimalThreshold:
    "That any threshold is economically optimal. No cost model exists; thresholds are illustrative.",
};

export type Mode = "plain" | "technical";

export function Section({ id, title, sub, children, className }: { id?: string; title: string; sub?: string; children: ReactNode; className?: string }) {
  return (
    <Card flat className={`cs-tpanel ${className ?? ""}`.trim()} id={id}>
      <header className="cs-tpanel__head">
        <h2 className="cs-tpanel__title">{title}</h2>
        {sub ? <p className="cs-tpanel__sub">{sub}</p> : null}
      </header>
      <div className="cs-tpanel__body">{children}</div>
    </Card>
  );
}

export function Means({ children }: { children: ReactNode }) {
  return (
    <p className="cs-tpanel__means">
      <strong>What this means:</strong> {children}
    </p>
  );
}

export function NotShow({ children }: { children: string }) {
  return (
    <p className="cs-tpanel__notshow">
      <strong>What this does NOT show:</strong> {children}
    </p>
  );
}

export function HealthStat({ label, value, hint, extra }: { label: string; value: ReactNode; hint?: string; extra?: ReactNode }) {
  return (
    <div className="cs-kpi">
      <p className="cs-kpi__label">{label}</p>
      <p className="cs-kpi__value cs-kpi__value--mono">{value}</p>
      <p className="cs-kpi__hint">{hint ?? "—"}</p>
      {extra ? <div className="cs-kpi__extra">{extra}</div> : null}
    </div>
  );
}

export interface ResearchData {
  phase: "loading" | "ready";
  card: ModelCard | null;
  results: Results | null;
  claims: ClaimRow[] | null;
  provenance: Provenance | null;
  source: ResearchSource | null;
  file: string | null;
  error: string;
  reload: () => void;
}

/** One load of everything the research pages read. Each part may fail on its own. */
export function useResearchData(): ResearchData {
  const [state, setState] = useState<Omit<ResearchData, "reload">>({
    phase: "loading",
    card: null,
    results: null,
    claims: null,
    provenance: null,
    source: null,
    file: null,
    error: "",
  });
  const [key, setKey] = useState(0);
  useEffect(() => {
    let alive = true;
    setState((s) => ({ ...s, phase: "loading", error: "" }));
    Promise.allSettled([api.modelCard(), api.results(), api.claims(), api.provenance()]).then(([card, results, claims, provenance]) => {
      if (!alive) return;
      const res = results.status === "fulfilled" ? results.value : null;
      setState({
        phase: "ready",
        card: card.status === "fulfilled" ? card.value : null,
        results: res,
        claims: claims.status === "fulfilled" ? claims.value.claims : null,
        provenance: provenance.status === "fulfilled" ? provenance.value : null,
        source: res ? (res.source as ResearchSource) : claims.status === "fulfilled" ? claims.value.source : null,
        file: res?.meta?.file ?? (claims.status === "fulfilled" ? claims.value.file : null),
        error: card.status === "rejected" ? (card.reason instanceof Error ? card.reason.message : "The model card did not load.") : "",
      });
    });
    return () => {
      alive = false;
    };
  }, [key]);
  const reload = useCallback(() => setKey((k) => k + 1), []);
  return { ...state, reload };
}

export function ResearchHeader({
  eyebrow,
  title,
  lede,
  source,
  file,
  mode,
  onMode,
}: {
  eyebrow: string;
  title: string;
  lede: string;
  source: ResearchSource | null;
  file?: string | null;
  mode?: Mode;
  onMode?: (mode: Mode) => void;
}) {
  const technical = mode === "technical";
  return (
    <header className="cs-page__head">
      <div>
        <p className="cs-eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
        <p className="cs-lede">{lede}</p>
        <div className="cs-page__flags">
          {source ? (
            <span className="cs-sourcechip" data-source={source}>
              <Database aria-hidden="true" focusable="false" size={13} />
              Source: {source} run{file ? ` · ${file}` : ""}
            </span>
          ) : null}
          {source === "quick" ? <QuickRunChip source={source} /> : null}
        </div>
      </div>
      {onMode ? (
        <div className="cs-transparency__mode" role="group" aria-label="Detail level">
          <Button variant={technical ? "secondary" : "primary"} size="sm" aria-pressed={!technical} onClick={() => onMode("plain")}>
            Plain language
          </Button>
          <Button variant={technical ? "primary" : "secondary"} size="sm" aria-pressed={technical} onClick={() => onMode("technical")}>
            Technical
          </Button>
        </div>
      ) : null}
    </header>
  );
}

const GEN_LABEL: Record<string, string> = {
  window_days: "Application window",
  temporal_drift: "Temporal drift",
  seasonality: "Seasonality",
  covariate_drift: "Covariate drift",
};
const GEN_UNIT: Record<string, (v: number) => string> = {
  window_days: (v) => `${v} days (${Math.round(v / 30.4)} months)`,
  temporal_drift: (v) => `${v} log-odds / year worsening`,
  seasonality: (v) => `${v} log-odds annual amplitude`,
  covariate_drift: (v) => `${(v * 100).toFixed(1)}% of range / year`,
};

/** Generator parameters, seeds, drift settings and the synthetic label, from the results file. */
export function ProvenancePanel({ provenance }: { provenance: Provenance | null }) {
  if (!provenance) {
    return (
      <Section title="Provenance" sub="where these numbers come from">
        <p className="cs-caption">Provenance is unavailable from this server, so no run details are shown.</p>
      </Section>
    );
  }
  const p = provenance;
  return (
    <Section title="Provenance" sub={`${p.file ?? "results"} · ${p.source} run${p.started ? ` · started ${p.started}` : ""}`} className="cs-provenance">
      <p className="cs-provenance__label" data-synthetic="true">
        {p.synthetic_label}
      </p>
      <div className="cs-provenance__grid">
        <dl className="cs-provenance__list" aria-label="Generator parameters">
          <div>
            <dt>Applicants per run</dt>
            <dd>{p.n?.toLocaleString("en-IN") ?? "—"}</dd>
          </div>
          <div>
            <dt>Signal strength</dt>
            <dd>{p.signal_strength ?? "—"}</dd>
          </div>
          {Object.entries(p.generator).map(([k, v]) => (
            <div key={k}>
              <dt>{GEN_LABEL[k] ?? k}</dt>
              <dd>{GEN_UNIT[k] ? GEN_UNIT[k](v) : String(v)}</dd>
            </div>
          ))}
          {p.runtime_s !== null ? (
            <div>
              <dt>Protocol runtime</dt>
              <dd>{Math.round(p.runtime_s / 60)} min</dd>
            </div>
          ) : null}
        </dl>
        <dl className="cs-provenance__list" aria-label="Seeds by strand">
          {Object.entries(p.seeds).map(([strand, seeds]) => (
            <div key={strand}>
              <dt>{strand}</dt>
              <dd className="cs-provenance__seeds">{seeds.join(", ")}</dd>
            </div>
          ))}
          {p.real_datasets.map((d) => (
            <div key={d.name}>
              <dt>Real data · {d.name}</dt>
              <dd>
                n = {d.n?.toLocaleString("en-IN") ?? "—"} · {d.source ?? "—"}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </Section>
  );
}
