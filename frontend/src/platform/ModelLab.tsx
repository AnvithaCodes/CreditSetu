import { useMemo, useState } from "react";
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ResearchNavigation } from "./Published";
import { Page, Panel, percent, pretty, Status, useResource } from "./client";
import { useThemePalette } from "./themePalette";

type TreeNode = {
  nodeid: number;
  split?: string;
  split_condition?: number;
  yes?: number;
  no?: number;
  missing?: number;
  leaf?: number;
  children?: TreeNode[];
};

type Lab = {
  model_version: string;
  samples: string[];
  profile: Record<string, number>;
  features: string[];
  tree_count: number;
  tree: TreeNode;
  visited: number[];
  leaf: number;
  progress: { trees: number; margin: number }[];
  raw_margin: number;
  raw_probability: number;
  calibrated_probability: number;
  bias: number;
};

type PlacedNode = {
  node: TreeNode;
  x: number;
  y: number;
  parentX?: number;
  parentY?: number;
  branchLabel?: string;
};

function layoutTree(root: TreeNode, features: string[]) {
  const placed: PlacedNode[] = [];
  let leafIdx = 0;

  function depthOf(n: TreeNode): number {
    if (!n.children?.length) return 1;
    return 1 + Math.max(...n.children.map(depthOf));
  }
  const maxDepth = Math.max(1, depthOf(root));

  function walk(n: TreeNode, depth: number): { x: number; y: number } {
    const y = 38 + depth * 92;
    let x: number;
    if (!n.children?.length) {
      x = 85 + leafIdx * 155;
      leafIdx += 1;
    } else {
      const childPos = n.children.map(c => walk(c, depth + 1));
      x = childPos.reduce((s, p) => s + p.x, 0) / childPos.length;
    }
    placed.push({ node: n, x, y });
    return { x, y };
  }

  walk(root, 0);

  // Attach parent positions & branch labels ("Yes" vs "No")
  const byId = new Map(placed.map(p => [p.node.nodeid, p]));
  for (const p of placed) {
    if (p.node.children?.length) {
      for (const ch of p.node.children) {
        const cp = byId.get(ch.nodeid);
        if (cp) {
          cp.parentX = p.x;
          cp.parentY = p.y;
          cp.branchLabel = ch.nodeid === p.node.yes ? "Yes" : "No";
        }
      }
    }
  }

  const width = Math.max(460, leafIdx * 155 + 30);
  const height = maxDepth * 92 + 30;

  function featureLabel(split?: string) {
    if (!split) return "Split";
    const m = split.match(/^f(\d+)$/);
    const raw = m ? features[+m[1]] : split;
    const label = pretty(raw || "Split");
    return label.length > 22 ? label.slice(0, 21) + "…" : label;
  }

  return { placed, width, height, featureLabel };
}

function SvgDecisionTree({ node, view }: { node: TreeNode; view: Lab }) {
  const pal = useThemePalette();
  const { placed, width, height, featureLabel } = useMemo(
    () => layoutTree(node, view.features),
    [node, view.features]
  );
  const visitedSet = useMemo(() => new Set(view.visited), [view.visited]);
  const byId = useMemo(() => new Map(placed.map(p => [p.node.nodeid, p])), [placed]);

  return (
    <div style={{ overflowX: "auto", padding: "4px 0" }}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: "100%", minWidth: Math.min(width, 520), height: "auto", maxHeight: 420 }}
        aria-label="Binary decision tree diagram"
      >
        {/* Edges first */}
        {placed.map(p => {
          if (p.parentX === undefined || p.parentY === undefined) return null;
          const active = visitedSet.has(p.node.nodeid);
          const mx = (p.parentX + p.x) / 2;
          const my = (p.parentY + p.y) / 2;
          return (
            <g key={`edge-${p.node.nodeid}`}>
              <line
                x1={p.parentX}
                y1={p.parentY + 22}
                x2={p.x}
                y2={p.y - 22}
                stroke={active ? pal.accent : pal.border}
                strokeWidth={active ? 3 : 1.5}
              />
              <rect x={mx - 14} y={my - 9} width={28} height={16} rx={4} fill={active ? pal.accentSoft : pal.surface2} stroke={active ? pal.accent : pal.border} />
              <text
                x={mx}
                y={my + 2}
                textAnchor="middle"
                fontSize={9}
                fontWeight={active ? 700 : 500}
                fill={active ? pal.ink : pal.inkMuted}
              >
                {p.branchLabel}
              </text>
            </g>
          );
        })}

        {/* Nodes */}
        {placed.map(({ node: n, x, y }) => {
          const active = visitedSet.has(n.nodeid);
          const isLeaf = n.leaf !== undefined;
          const boxW = 136;
          const boxH = 44;
          const parentReached = byId.get(n.nodeid);
          void parentReached;
          return (
            <g key={n.nodeid}>
              <rect
                x={x - boxW / 2}
                y={y - boxH / 2}
                width={boxW}
                height={boxH}
                rx={8}
                fill={active ? (isLeaf ? pal.accent : pal.accentSoft) : pal.surface}
                stroke={active ? pal.accent : pal.borderStrong}
                strokeWidth={active ? 2.5 : 1.2}
              />
              {isLeaf ? (
                <>
                  <text x={x} y={y - 4} textAnchor="middle" fontSize={9.5} fontWeight={600} fill={active ? pal.onAccent : pal.inkMuted}>
                    Leaf #{n.nodeid}
                  </text>
                  <text x={x} y={y + 11} textAnchor="middle" fontSize={11} fontWeight={700} fill={active ? pal.onAccent : pal.ink}>
                    {n.leaf! >= 0 ? "+" : ""}{n.leaf!.toFixed(5)}
                  </text>
                </>
              ) : (
                <>
                  <text x={x} y={y - 4} textAnchor="middle" fontSize={9.5} fontWeight={700} fill={pal.ink}>
                    {featureLabel(n.split)}
                  </text>
                  <text x={x} y={y + 11} textAnchor="middle" fontSize={9.5} fill={active ? pal.ink : pal.inkMuted}>
                    {"< "} {n.split_condition?.toPrecision(4)}
                  </text>
                </>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export default function ModelLab() {
  const pal = useThemePalette();
  const [sample, S] = useState(0);
  const [tree, T] = useState(0);
  const result = useResource<Lab>("/model-lab?sample=" + sample + "&tree=" + tree);
  const metadata = useResource<Lab>("/model-lab");
  const data = result.data;
  const selectors = metadata.data;

  return (
    <>
      <ResearchNavigation />
      <Page title="Model Lab" description="Glass-box inspector showing how the 150-tree XGBoost model actually splits features and adds tree scores together.">
        <div className="plat-split">
          <Panel title="1. Choose a sample applicant and tree">
            <p className="plat-muted">
              Select a synthetic applicant profile and any individual tree (1–{selectors?.tree_count || 150}) to trace its exact decision path.
            </p>
            <div className="plat-fields">
              <label>Sample applicant
                <select aria-label="Sample" value={sample} onChange={e => S(+e.target.value)}>
                  {selectors?.samples.map((label, i) => <option key={i} value={i}>{label}</option>)}
                </select>
              </label>
              <label>Decision tree (out of {selectors?.tree_count || 150})
                <select aria-label="Tree" value={tree} onChange={e => T(+e.target.value)}>
                  {Array.from({ length: selectors?.tree_count || 0 }, (_, i) => <option key={i} value={i}>Tree {i + 1}</option>)}
                </select>
              </label>
            </div>
            <Status busy={result.busy} error={result.error} />
          </Panel>

          <Panel title="2. Full ensemble output & calibration">
            <p className="plat-muted">
              Each tree outputs a small leaf score. Adding all {data?.tree_count || 150} leaf scores to the base bias gives the <strong>Total raw margin</strong> (log-odds score), which is converted to a <strong>Raw probability</strong> and then adjusted by <strong>Isotonic Calibration</strong> to get the final <strong>Calibrated P(repay)</strong> score.
            </p>
            {data && (() => {
              const delta = data.calibrated_probability - data.raw_probability;
              const dir = Math.abs(delta) < 0.0005 ? "kept unchanged" : delta > 0 ? "increased" : "decreased";
              const sign = delta > 0 ? "+" : "";
              return (
                <>
                  <ul className="plat-statlist">
                    <li>Total raw margin (score) <b>{data.raw_margin.toFixed(4)}</b></li>
                    <li>Raw probability <b>{percent(data.raw_probability)}</b></li>
                    <li>Calibrated P(repay) <b>{percent(data.calibrated_probability)}</b></li>
                    <li>Calibration shift <b>{sign}{(delta * 100).toFixed(2)}%</b></li>
                  </ul>
                  <div className="plat-callout-note">
                    <strong>What Isotonic Calibration is doing:</strong> Raw XGBoost probabilities can be slightly over- or under-confident. Isotonic Calibration fits a monotone (non-decreasing) step curve on validation data so predicted probabilities match real-world repayment rates (e.g. 80% means ~80/100 similar MSMEs repay). For this applicant, calibration <strong>{dir}</strong> the score from <strong>{percent(data.raw_probability)}</strong> to <strong>{percent(data.calibrated_probability)}</strong>.
                  </div>
                  <small style={{ display: "block", marginTop: 8 }}>Base bias: {data.bias.toFixed(4)} · Model version: {data.model_version}</small>
                </>
              );
            })()}
          </Panel>
        </div>

        {data && (
          <>
            <Panel title={`3. Decision Tree #${tree + 1} (selected leaf adds ${data.leaf >= 0 ? "+" : ""}${data.leaf.toFixed(5)} log-odds)`}>
              <p className="plat-muted">
                Starting from the top root node, the applicant follows the <strong>teal highlighted path</strong> down to a leaf. Positive leaf numbers raise repayment likelihood; negative leaf numbers lower it.
              </p>
              <SvgDecisionTree node={data.tree} view={data} />
              <details style={{ marginTop: 10 }}>
                <summary>View exact input values for this applicant</summary>
                <dl className="plat-facts" style={{ marginTop: 8 }}>
                  {Object.entries(data.profile).map(([name, value]) => (
                    <div key={name}><dt>{pretty(name)}</dt><dd>{value}</dd></div>
                  ))}
                </dl>
              </details>
            </Panel>

            <Panel title={`4. Raw margin as trees accumulate (Final score: ${data.raw_margin.toFixed(4)} → ${percent(data.calibrated_probability)} P(repay))`}>
              <p className="plat-muted">
                <strong>Why it starts where it does:</strong> Before any tree runs, XGBoost starts from the dataset's global <strong>Base bias ({data.bias.toFixed(4)})</strong> — the average baseline log-odds before seeing this applicant. At <strong>Tree 1</strong> (left edge), the chart equals <code>Base bias + Tree 1's leaf</code>.
              </p>
              <p className="plat-muted">
                <strong>How it adds them:</strong> Each subsequent tree (Tree 2 … Tree {data.tree_count}) was trained to fix the remaining error left by earlier trees. For this applicant, XGBoost walks down each tree to get one leaf number and <strong>adds it to the running total</strong>. Above <strong>0.0</strong> leans toward repayment; below <strong>0.0</strong> leans toward default.
              </p>
              <div className="plat-chart">
                <ResponsiveContainer>
                  <AreaChart data={data.progress}>
                    <CartesianGrid vertical={false} />
                    <XAxis dataKey="trees" type="number" domain={[1, data.tree_count]} label={{ value: "Trees included", position: "insideBottom", offset: -2, fontSize: 11 }} />
                    <YAxis domain={["auto", "auto"]} />
                    <ReferenceLine y={data.bias} stroke={pal.borderStrong} strokeDasharray="2 2" label={{ value: `Base bias: ${data.bias.toFixed(3)}`, position: "insideTopLeft", fontSize: 10, fill: pal.inkMuted }} />
                    <ReferenceLine y={0} stroke={pal.inkSubtle} strokeDasharray="4 4" label={{ value: "0.0 (50/50)", position: "insideTopRight", fontSize: 10, fill: pal.inkMuted }} />
                    <ReferenceLine y={data.raw_margin} stroke={pal.accent} strokeDasharray="3 3" label={{ value: `Final margin: ${data.raw_margin.toFixed(3)}`, position: "insideBottomRight", fontSize: 10, fill: pal.accent }} />
                    <Tooltip formatter={v => Number(v).toFixed(5)} labelFormatter={l => `After ${l} trees`} />
                    <Area dataKey="margin" type="linear" isAnimationActive={false} stroke={pal.accent} fill={pal.accentSoft} strokeWidth={2} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
              <p className="plat-muted" style={{ marginTop: 8 }}>
                <strong>Pipeline summary:</strong> Base bias (<code>{data.bias.toFixed(4)}</code>) + all {data.tree_count} tree leaves = Raw margin (<code>{data.raw_margin.toFixed(4)}</code>) → Sigmoid = Raw P (<code>{percent(data.raw_probability)}</code>) → Isotonic Calibration = <strong>{percent(data.calibrated_probability)} Calibrated P(repay)</strong>.
              </p>
            </Panel>
          </>
        )}
      </Page>
    </>
  );
}
