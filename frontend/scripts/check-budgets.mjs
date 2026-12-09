#!/usr/bin/env node
/**
 * Bundle budgets, checked on the production build (run after `npm run build`):
 *   initial JS  -- the entry script plus every <link rel="modulepreload"> in dist/index.html,
 *                  gzip level 9, summed:            <= 160 KB
 *   route chunk -- every other JS chunk in dist/assets, gzip level 9, each: <= 120 KB
 * Prints a table and exits 1 when a budget is exceeded. `--json out.json` also writes it.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const KB = 1024;
// initial: 250 KB before the lazy locales (B13), 180 KB before the entry diet (149.0 KB at the
// time: framer-motion layout features, demo tour, greeting/voice, sign-in page, page
// translation and offline fixtures moved to lazy chunks). Keep >= 10 KB of headroom.
const BUDGET = { initial: 160 * KB, chunk: 120 * KB };
const dist = new URL("../dist/", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const html = readFileSync(join(dist, "index.html"), "utf8");
const initialFiles = [
  ...html.matchAll(/<script[^>]+type="module"[^>]+src="\/assets\/([^"]+\.js)"/g),
  ...html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="\/assets\/([^"]+\.js)"/g),
].map((m) => m[1]);
const gz = (file) => gzipSync(readFileSync(join(dist, "assets", file)), { level: 9 }).length;

const chunks = readdirSync(join(dist, "assets")).filter((f) => f.endsWith(".js"));
const initial = initialFiles.reduce((sum, f) => sum + gz(f), 0);
const routes = chunks.filter((f) => !initialFiles.includes(f)).map((f) => ({ file: f, gzip: gz(f) })).sort((a, b) => b.gzip - a.gzip);

const fmt = (n) => `${(n / KB).toFixed(1)} KB`;
const failures = [];
console.log(`initial JS (${initialFiles.join(", ")}): ${fmt(initial)} gzip  [budget ${fmt(BUDGET.initial)}]`);
if (initial > BUDGET.initial) failures.push(`initial JS ${fmt(initial)} > ${fmt(BUDGET.initial)}`);
console.log(`route chunks (${routes.length}), largest first  [budget ${fmt(BUDGET.chunk)} each]:`);
for (const r of routes.slice(0, 10)) console.log(`  ${fmt(r.gzip).padStart(9)}  ${r.file}`);
for (const r of routes) if (r.gzip > BUDGET.chunk) failures.push(`${r.file} ${fmt(r.gzip)} > ${fmt(BUDGET.chunk)}`);

const jsonAt = process.argv.indexOf("--json");
if (jsonAt > 0) {
  writeFileSync(process.argv[jsonAt + 1], JSON.stringify({ budget: BUDGET, initial: { files: initialFiles, gzip: initial }, routes }, null, 2));
}
if (failures.length) {
  console.error(`\nbudget exceeded:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nall bundle budgets met");
