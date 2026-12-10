#!/usr/bin/env node
/**
 * Colour lint: raw colours are banned outside the token file.
 *
 * Fails if any file under frontend/src (or frontend/index.html) contains a hex
 * literal or a literal rgb()/rgba()/hsl()/hsla() call. The only exemption is
 * frontend/src/design/tokens.css, which is the single source of truth.
 *
 * Run from `frontend/`:  npm run lint
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const SCAN_DIR = join(ROOT, "frontend", "src");
const EXTRA_FILES = [join(ROOT, "frontend", "index.html")];
const TOKENS_FILE = resolve(ROOT, "frontend", "src", "design", "tokens.css");

const ALLOWED_EXT = new Set([".css", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".html"]);
const PATTERNS = [
  { name: "hex colour", re: /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g },
  { name: "rgb()/hsl() literal", re: /\b(?:rgba?|hsla?)\s*\(/g },
];

/** @param {string} dir @returns {string[]} */
function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walk(full));
    else if (st.isFile() && ALLOWED_EXT.has(extname(full))) out.push(full);
  }
  return out;
}

/* CSS named colours are raw colours too (e.g. fill="brown"). Only colour-valued props and
 * declarations are checked, so ordinary words in copy are never flagged. */
const NAMED =
  "brown|maroon|sienna|chocolate|peru|tan|orange|orangered|gold|goldenrod|olive|red|green|blue|navy|teal|purple|violet|pink|yellow|lime|aqua|fuchsia|silver|gray|grey|black|white|crimson|coral|salmon|khaki|beige|indigo|cyan|magenta|turquoise";
const NAMED_PROP = new RegExp(
  String.raw`\b(?:fill|stroke|color|stopColor|background|backgroundColor|borderColor)\s*[=:]\s*\{?\s*["'\x60](?:${NAMED})["'\x60]`,
  "gi",
);
const NAMED_DECL = new RegExp(
  String.raw`(?:^|[;{\s])(?:color|background(?:-color)?|fill|stroke|border(?:-color)?)\s*:\s*(?:${NAMED})\s*[;}!]`,
  "gim",
);

/* Chart series (Recharts marks) may only use the chart palette: pal.chart.*, pal.series, or a
 * --chart-* token. Semantic colours such as --refer (brown in the day theme) are banned there. */
const SERIES_MARK = /<(Bar|Line|Area|Cell|Scatter|Pie|Radar|RadialBar)\b((?:\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}|"[^"]*"|[^>{"])*)>/g;
const SERIES_PROP = /\b(fill|stroke)=(?:\{([^}]*)\}|"([^"]*)")/g;
const SERIES_OK = /chart|series|^["']?(none|transparent|currentColor)["']?$|^url\(/;

/** @param {string} source @param {number} index */
function position(source, index) {
  const before = source.slice(0, index);
  return { line: before.split(/\r?\n/).length, column: index - before.lastIndexOf("\n") };
}

/** @param {string} file @returns {{line:number, column:number, text:string}[]} */
function violations(file) {
  if (resolve(file) === TOKENS_FILE) return [];
  const source = readFileSync(file, "utf8");
  const lines = source.split(/\r?\n/);
  const found = [];
  for (const re of [NAMED_PROP, NAMED_DECL]) {
    re.lastIndex = 0;
    let named;
    while ((named = re.exec(source))) {
      const at = position(source, named.index);
      found.push({ ...at, text: `named colour: ${lines[at.line - 1].trim()}` });
    }
  }
  if (/from\s+["']recharts["']/.test(source)) {
    SERIES_MARK.lastIndex = 0;
    let mark;
    while ((mark = SERIES_MARK.exec(source))) {
      SERIES_PROP.lastIndex = 0;
      let prop;
      while ((prop = SERIES_PROP.exec(mark[2]))) {
        const value = (prop[2] ?? prop[3] ?? "").trim();
        if (SERIES_OK.test(value)) continue;
        const at = position(source, mark.index);
        found.push({
          ...at,
          text: `off-palette chart series (${mark[1]} ${prop[1]}=${value}): use pal.chart.*, pal.series or var(--chart-*)`,
        });
      }
    }
  }
  for (const pattern of PATTERNS) {
    pattern.re.lastIndex = 0;
    let match;
    while ((match = pattern.re.exec(source))) {
      const before = source.slice(0, match.index);
      const line = before.split(/\r?\n/).length;
      // HTML <meta name="theme-color"> cannot consume CSS custom properties; allow that tag in index.html.
      if (resolve(file) === EXTRA_FILES[0] && /<meta\s+name=["']theme-color["']/i.test(lines[line - 1])) continue;
      const column = match.index - before.lastIndexOf("\n");
      found.push({
        line,
        column,
        text: `${pattern.name}: ${lines[line - 1].trim()}`,
      });
    }
  }
  return found.sort((a, b) => a.line - b.line || a.column - b.column);
}

let files;
try {
  files = [...walk(SCAN_DIR), ...EXTRA_FILES];
} catch (error) {
  console.error(`lint-colors: ${error.message}`);
  process.exit(1);
}

let total = 0;
for (const file of files) {
  if (!statSync(file).isFile()) continue;
  const issues = violations(file);
  for (const issue of issues) {
    total += 1;
    console.error(`${relative(ROOT, file)}:${issue.line}:${issue.column}  ${issue.text}`);
  }
}

if (total > 0) {
  console.error(`\n${total} raw or off-palette colour value(s) found.`);
  console.error("Use a CSS variable from frontend/src/design/tokens.css instead (chart series: the --chart-* palette).");
  process.exit(1);
}

console.log(`No raw colours outside ${relative(ROOT, TOKENS_FILE)}.`);
