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

/** @param {string} file @returns {{line:number, column:number, text:string}[]} */
function violations(file) {
  if (resolve(file) === TOKENS_FILE) return [];
  const source = readFileSync(file, "utf8");
  const lines = source.split(/\r?\n/);
  const found = [];
  for (const pattern of PATTERNS) {
    pattern.re.lastIndex = 0;
    let match;
    while ((match = pattern.re.exec(source))) {
      const before = source.slice(0, match.index);
      const line = before.split(/\r?\n/).length;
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
  console.error(`\n${total} raw colour value(s) found.`);
  console.error("Use a CSS variable from frontend/src/design/tokens.css instead.");
  process.exit(1);
}

console.log(`No raw colours outside ${relative(ROOT, TOKENS_FILE)}.`);
