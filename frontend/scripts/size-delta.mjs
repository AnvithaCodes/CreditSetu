#!/usr/bin/env node
/**
 * Bundle size delta between two `check-budgets.mjs --json` reports (base branch vs this PR),
 * as Markdown for the PR comment and the job summary:
 *
 *   node scripts/size-delta.mjs bundle-base.json bundle-head.json > bundle-delta.md
 *
 * Chunks are matched by name without the content hash (QueuePage-AbC123.js -> QueuePage);
 * several chunks with one name are summed. Only chunks that moved by >= 0.1 KB are listed.
 * A missing or unreadable report is reported as such (the base may predate the --json flag).
 */
import { existsSync, readFileSync } from "node:fs";

export const MARKER = "<!-- bundle-size-delta -->";
const KB = 1024;
const NOISE = 0.1 * KB;

function read(path) {
  if (!path || !existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

const kb = (n) => `${(n / KB).toFixed(1)} KB`;
const signed = (n) => (Math.abs(n) < 0.05 * KB ? "±0.0 KB" : `${n > 0 ? "+" : "−"}${(Math.abs(n) / KB).toFixed(1)} KB`);
const pct = (n, of) => (of ? ` (${n > 0 ? "+" : n < 0 ? "−" : "±"}${Math.abs((n / of) * 100).toFixed(1)}%)` : "");

/** "assets/QueuePage-CCjTOe6C.js" -> "QueuePage". */
export function chunkName(file) {
  return file.replace(/^.*\//, "").replace(/\.js$/, "").replace(/-[A-Za-z0-9_-]{8}$/, "");
}

function byName(report) {
  const out = new Map();
  for (const r of report?.routes ?? []) out.set(chunkName(r.file), (out.get(chunkName(r.file)) ?? 0) + r.gzip);
  return out;
}

export function delta(base, head) {
  const lines = [MARKER, "### Bundle size", ""];
  if (!head) {
    lines.push("No bundle report for this PR (the build or the budget check did not run).");
    return lines.join("\n") + "\n";
  }
  const budget = head.budget?.initial ?? 0;
  const initial = head.initial.gzip;
  const headroom = budget - initial;
  const status = headroom < 0 ? "❌ over budget" : headroom < 10 * KB ? "⚠️ under 10 KB headroom" : "✅";
  const totalHead = initial + (head.routes ?? []).reduce((s, r) => s + r.gzip, 0);

  if (!base) {
    lines.push("| | this PR | budget | headroom |", "|---|---:|---:|---:|");
    lines.push(`| **initial JS** (gzip) | ${kb(initial)} | ${kb(budget)} | ${kb(headroom)} ${status} |`);
    lines.push(`| all JS (gzip) | ${kb(totalHead)} | | |`, "", "_No base report to compare with (the base branch did not build)._");
    return lines.join("\n") + "\n";
  }

  const totalBase = base.initial.gzip + (base.routes ?? []).reduce((s, r) => s + r.gzip, 0);
  const d = initial - base.initial.gzip;
  lines.push("| | base | this PR | delta | budget | headroom |", "|---|---:|---:|---:|---:|---:|");
  lines.push(
    `| **initial JS** (gzip) | ${kb(base.initial.gzip)} | ${kb(initial)} | **${signed(d)}**${pct(d, base.initial.gzip)} | ${kb(budget)} | ${kb(headroom)} ${status} |`,
  );
  lines.push(`| all JS (gzip) | ${kb(totalBase)} | ${kb(totalHead)} | ${signed(totalHead - totalBase)}${pct(totalHead - totalBase, totalBase)} | | |`);

  const before = byName(base);
  const after = byName(head);
  const names = new Set([...before.keys(), ...after.keys()]);
  const moved = [...names]
    .map((name) => ({ name, a: before.get(name) ?? 0, b: after.get(name) ?? 0 }))
    .filter((c) => Math.abs(c.b - c.a) >= NOISE)
    .sort((x, y) => Math.abs(y.b - y.a) - Math.abs(x.b - x.a));
  if (moved.length) {
    lines.push("", "<details><summary>Lazy chunks that changed (" + moved.length + ")</summary>", "");
    lines.push("| chunk | base | this PR | delta |", "|---|---:|---:|---:|");
    for (const c of moved.slice(0, 40)) {
      lines.push(`| \`${c.name}\` | ${c.a ? kb(c.a) : "new"} | ${c.b ? kb(c.b) : "removed"} | ${signed(c.b - c.a)} |`);
    }
    if (moved.length > 40) lines.push(`| … ${moved.length - 40} more | | | |`);
    lines.push("", "</details>");
  }
  lines.push("", `<sub>Initial JS = the entry script + its modulepreloads, gzip -9 (scripts/check-budgets.mjs).</sub>`);
  return lines.join("\n") + "\n";
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("size-delta.mjs")) {
  const [basePath, headPath] = process.argv.slice(2);
  process.stdout.write(delta(read(basePath), read(headPath)));
}
