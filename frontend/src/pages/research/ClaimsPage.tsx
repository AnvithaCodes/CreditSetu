import { useMemo, useState } from "react";
import { FileCode2 } from "lucide-react";
import type { ClaimRow } from "../../api";
import { Drawer, FilterChips, Skeleton, VerdictChip } from "../../components/ui";
import { ProgressRing } from "../../components/officer/ProgressRing";
import { STRANDS } from "../../lib/research";
import { Crossfade, Stagger } from "../../motion";
import { Means, NotShow, ProvenancePanel, ResearchHeader, Section, useResearchData } from "./shared";

type StrandFilter = "ALL" | string;

const strandOf = (c: ClaimRow) => c.strand ?? c.section.split("/")[0].trim();

/**
 * /research/claims: every published sentence and its executable check. A ring of 34 segments
 * (one per claim) labelled with the run it was checked against, strand filters A-E (plus the
 * mitigation, real-data and cross-check groups), and a card per claim; opening one shows its
 * evidence and where its check lives in the code.
 */
export function ClaimsPage() {
  const data = useResearchData();
  const [strand, setStrand] = useState<StrandFilter>("ALL");
  const [open, setOpen] = useState<ClaimRow | null>(null);
  const claims = useMemo(() => data.claims ?? [], [data.claims]);
  const verified = claims.filter((c) => c.status === "PASS").length;
  const counts = useMemo(() => {
    const t: Record<string, number> = {};
    for (const c of claims) t[strandOf(c)] = (t[strandOf(c)] ?? 0) + 1;
    return t;
  }, [claims]);
  const shown = strand === "ALL" ? claims : claims.filter((c) => strandOf(c) === strand);
  const order = Object.keys(STRANDS).filter((k) => counts[k]);

  return (
    <div className="cs-page cs-transparency cs-research cs-claimspage">
      <ResearchHeader
        eyebrow="Researcher · Claims"
        title="Claims register"
        lede="Every sentence we publish about the results, each with an executable check against the stored run. A sentence that stops verifying must not be quoted."
        source={data.source}
        file={data.file}
      />
      <Crossfade id={data.phase}>
        {data.phase === "loading" ? (
          <div className="cs-transparency__loading" role="status" aria-label="Loading the claims register">
            <Skeleton height={140} />
            <Skeleton height={320} />
          </div>
        ) : !data.claims ? (
          <Section id="claims" title="Claims check" sub="from /research/claims">
            <p className="cs-caption">The claims register is unavailable in this environment, so no claim is shown as verified.</p>
          </Section>
        ) : (
          <Stagger className="cs-transparency__stack" count={3}>
            <Stagger.Item>
              <Section id="claims" title="Claims check" sub={`${verified}/${claims.length} verified · every statement has an executable check`}>
                <div className="cs-claims__top">
                  <ProgressRing done={verified} total={claims.length} segments={claims.length} label="Claims verified">
                    <span className="cs-ring__num">
                      {verified}/{claims.length}
                    </span>
                    <span className="cs-ring__of">verified</span>
                  </ProgressRing>
                  <div className="cs-claims__intro">
                    <p className="cs-claims__source" data-source={data.source ?? "none"}>
                      Checked against the <strong>{data.source ?? "unknown"}</strong> run{data.file ? ` (${data.file})` : ""}.
                    </p>
                    <p className="cs-caption">
                      Registered in <code>src/claims.py</code>. A comparison verifies only if the paired 95% interval over seeds excludes zero in
                      the claimed direction; a “no difference” claim only if it includes zero.
                    </p>
                    <FilterChips<StrandFilter>
                      label="Filter by strand"
                      value={strand}
                      onChange={setStrand}
                      options={[
                        { value: "ALL", label: "All", count: claims.length },
                        ...order.map((k) => ({ value: k, label: `${k} · ${STRANDS[k]}`, count: counts[k] })),
                      ]}
                    />
                  </div>
                </div>
                {shown.length === 0 ? (
                  <p className="cs-caption" role="status">
                    {claims.length === 0 ? "No claims are registered in this run." : "No claims in this strand."}
                  </p>
                ) : null}
                <ul className="cs-claimgrid" aria-label="Claims">
                  {shown.map((c) => (
                    <li key={c.id} className="cs-claimcard">
                      <span className="cs-claimcard__head">
                        <span className="cs-claimcard__id">{c.id}</span>
                        <span className="cs-claimcard__strand">{STRANDS[strandOf(c)] ?? c.section}</span>
                        <VerdictChip kind="claim" status={c.status} />
                      </span>
                      <span className="cs-claimcard__statement">{c.statement}</span>
                      {/* The whole card opens the detail: this button's hit area is stretched over it. */}
                      <button
                        type="button"
                        className="cs-claimcard__more"
                        onClick={() => setOpen(c)}
                        data-claim={c.id}
                        aria-haspopup="dialog"
                        aria-label={`${c.id}: evidence and code`}
                      >
                        Evidence and code
                      </button>
                    </li>
                  ))}
                </ul>
                <Means>Each card is a sentence from the README, report or viva. Verified means its check passes on the run named above.</Means>
                <NotShow>That a verified claim holds for real borrowers. The checks run on synthetic data (and, for strand R, two public datasets).</NotShow>
              </Section>
            </Stagger.Item>
            <Stagger.Item>
              <ProvenancePanel provenance={data.provenance} />
            </Stagger.Item>
          </Stagger>
        )}
      </Crossfade>

      <Drawer open={open !== null} onClose={() => setOpen(null)} title={open ? `${open.id} · ${STRANDS[strandOf(open)] ?? open.section}` : "Claim"}>
        {open ? (
          <div className="cs-claimdetail" data-claim={open.id}>
            <VerdictChip kind="claim" status={open.status} />
            <p className="cs-claimdetail__statement">{open.statement}</p>
            <h3 className="cs-claimdetail__h">Evidence</h3>
            <p className="cs-claimdetail__evidence">{open.evidence}</p>
            <p className="cs-caption">
              Section {open.section} · checked against {data.file ?? "the stored results"}
            </p>
            {open.code ? (
              <>
                <h3 className="cs-claimdetail__h">
                  <FileCode2 aria-hidden="true" focusable="false" size={16} /> Code
                </h3>
                <p className="cs-claimdetail__loc">
                  <code>
                    {open.code.file}:{open.code.line}
                  </code>{" "}
                  · <code>{open.code.function}()</code>
                </p>
                <pre className="cs-claimdetail__src" tabIndex={0} aria-label={`Source of ${open.code.function}`}>
                  <code>{open.code.source}</code>
                </pre>
              </>
            ) : (
              <p className="cs-caption">This server does not report where the check lives.</p>
            )}
          </div>
        ) : null}
      </Drawer>
    </div>
  );
}
