/**
 * Contrast gate for the CreditSetu design tokens.
 *
 * Parses `frontend/src/design/tokens.css`, resolves both themes, and verifies
 * every text/background pair at >= 4.5:1 and every control border at >= 3:1.
 * Exits 1 on any failure so CI blocks the merge.
 *
 * Run from `frontend/`:  npm run check:contrast
 * Or directly:           npx tsx scripts/check-contrast.ts
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const TOKENS_PATH = resolve(HERE, "../frontend/src/design/tokens.css");

const TEXT_MIN = 4.5;
const BORDER_MIN = 3;

type Rgb = [number, number, number];

/** Text on these backgrounds must clear 4.5:1. */
const TEXT_PAIRS: ReadonlyArray<readonly [fg: string, bg: string]> = [
  // Core surfaces
  ["ink", "bg"],
  ["ink", "surface"],
  ["ink", "surface-2"],
  ["ink", "accent-soft"],
  // --pink-soft is decoration only (it is a day token and is never redefined
  // for night), so text is not allowed on it at all.
  ["ink-muted", "bg"],
  ["ink-muted", "surface"],
  ["ink-muted", "surface-2"],
  ["ink-subtle", "bg"],
  ["ink-subtle", "surface"],
  ["ink-subtle", "surface-2"],
  // Accent + inverse
  ["accent", "bg"],
  ["accent", "surface"],
  ["on-accent", "accent"],
  ["on-nav-pill", "nav-pill"],
  // Data accent is only used on surface cards.
  ["cyan", "surface"],
  // Status pairs — these always travel together.
  ["approve", "approve-bg"],
  ["refer", "refer-bg"],
  ["reject", "reject-bg"],
  // Status text is also used as plain text on surfaces (FactorChip, BandGauge).
  ["approve", "surface"],
  ["refer", "surface"],
  ["reject", "surface"],
  // Danger button text on the reject fill; numbered band badges (people map) on every band.
  ["surface", "reject"],
  ["surface", "approve"],
  ["surface", "refer"],
  // Text on the translucent glass card over the hero (composited over --bg).
  ["ink", "glass"],
  ["ink-muted", "glass"],
  ["accent", "glass"],
  // Bharat palette: saffron text on every page surface and on the wash; ink on the saffron fill;
  // the impact band; page text on both wash stops.
  ["saffron-ink", "bg"],
  ["saffron-ink", "surface"],
  ["saffron-ink", "surface-2"],
  ["saffron-ink", "wash-1"],
  ["saffron-ink", "wash-2"],
  ["on-saffron", "saffron-fill"],
  ["on-band", "band-bg"],
  ["ink", "wash-1"],
  ["ink", "wash-2"],
  ["ink-muted", "wash-1"],
  ["ink-muted", "wash-2"],
  ["accent", "wash-1"],
  ["accent", "wash-2"],
  // Nova: ink on the stat-tile tints; text on the dark stage panels.
  ...(["tint-violet", "tint-peach", "tint-mint", "tint-sky", "tint-rose"] as const).flatMap(
    (tint) => [["ink", tint], ["ink-muted", tint]] as const,
  ),
  ...(["stage-1", "stage-2", "stage-3"] as const).flatMap(
    (stage) => [["on-stage", stage], ["on-stage-muted", stage]] as const,
  ),
];

/** Text on glass cards: checked composited over the page AND over every aurora stop, because
 *  glass shows the aurora through it. */
const GLASS_TEXT: ReadonlyArray<readonly [fg: string, glass: string]> = [
  ["ink", "glass-card"],
  ["ink-muted", "glass-card"],
  ["ink-subtle", "glass-card"],
  ["accent", "glass-card"],
  ["ink", "sidebar"],
  ["ink-muted", "sidebar"],
  ["ink", "glass"],
  ["ink-muted", "glass"],
];
const AURORA = ["aurora-1", "aurora-2", "aurora-3"] as const;

/** Page text that can sit where the (blurred) aurora light reaches: checked at the light's
 *  full strength, composited over the page background. */
const BARE_AURORA_TEXT = ["ink", "ink-muted", "ink-subtle", "accent"] as const;

/** Text on gradients: every stop must clear 4.5:1 on its own. */
const GRADIENT_TEXT: ReadonlyArray<readonly [fg: string, stops: readonly string[]]> = [
  ["on-card", ["card-1", "card-2", "card-3"]],
  ["on-accent", ["accent", "accent-2"]],
];

/** Input / control boundaries must clear 3:1 on every surface. */
const BORDER_PAIRS: ReadonlyArray<readonly [border: string, bg: string]> = [
  ["border-strong", "surface"],
  ["border-strong", "surface-2"],
  ["border-strong", "bg"],
  // Saffron-deep is for borders and icons (3:1), never small text on the page background.
  ["saffron-deep", "surface"],
  ["saffron-deep", "bg"],
  // Chart series (3:1 against every surface a chart sits on).
  ...(["chart-indigo", "chart-cyan", "chart-saffron", "chart-success"] as const).flatMap(
    (series) => (["surface", "surface-2", "bg"] as const).map((bg) => [series, bg] as const),
  ),
  // Non-text graphics (3:1): the accent icon on its soft chip (officer needs-attention list),
  // the accent selection bar on a just-inserted queue row, the progress-ring segments.
  ["accent", "accent-soft"],
  ["accent", "surface"],
  ["accent", "bg"],
  ["cyan", "surface-2"],
  // Research lab bars on their tracks: the gap and default-rate bars, drift alert bars.
  ["accent", "surface-2"],
  ["refer", "surface-2"],
  ["refer", "approve-bg"],
  ["accent", "approve-bg"],
  // The demo QR code (dark on light in both themes).
  ["qr-ink", "qr-bg"],
];

const THEMES = ["day", "night"] as const;
type ThemeName = (typeof THEMES)[number];

function extractBlock(css: string, selector: string): string {
  const at = css.indexOf(selector);
  if (at === -1) throw new Error(`selector not found in tokens.css: ${selector}`);
  const open = css.indexOf("{", at);
  const close = css.indexOf("}", open);
  if (open === -1 || close === -1) throw new Error(`unterminated block for ${selector}`);
  return css.slice(open + 1, close);
}

function parseDeclarations(block: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /--([\w-]+)\s*:\s*([^;]+);/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(block))) out.set(m[1], m[2].trim());
  return out;
}

function parseHex(raw: string, token: string): Rgb {
  const value = raw.trim();
  const m = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value);
  if (!m) throw new Error(`${token} is not a hex colour: ${raw}`);
  let hex = m[1];
  if (hex.length === 3 || hex.length === 4) hex = hex.slice(0, 3).split("").map((c) => c + c).join("");
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return [r, g, b];
}

/** Alpha of an 8-digit hex (1 when there is none). */
function alphaOf(raw: string): number {
  const m = /^#([0-9a-f]{8}|[0-9a-f]{4})$/i.exec(raw.trim());
  if (!m) return 1;
  const a = m[1].length === 8 ? m[1].slice(6, 8) : m[1][3] + m[1][3];
  return parseInt(a, 16) / 255;
}

/** A translucent token as it renders over the theme background (source-over). */
function composite(raw: string, token: string, under: string): Rgb {
  const top = parseHex(raw, token);
  const a = alphaOf(raw);
  if (a >= 1) return top;
  const base = parseHex(under, "--bg");
  return [0, 1, 2].map((i) => Math.round(top[i] * a + base[i] * (1 - a))) as Rgb;
}

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance([r, g, b]: Rgb): number {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: Rgb, b: Rgb): number {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

function fmt(n: number): string {
  return n.toFixed(2);
}

function main(): void {
  const css = readFileSync(TOKENS_PATH, "utf8");
  const day = parseDeclarations(extractBlock(css, ':root,[data-theme="day"]'));
  const night = new Map(day);
  // Night intentionally omits decoration-only tokens (pink-soft, aurora); they
  // stay available through :root, exactly as the cascade resolves them.
  for (const [name, value] of parseDeclarations(extractBlock(css, '[data-theme="night"]'))) {
    night.set(name, value);
  }
  const themes = new Map<ThemeName, Map<string, string>>([
    ["day", day],
    ["night", night],
  ]);

  const failures: string[] = [];
  let checks = 0;

  for (const theme of THEMES) {
    const tokens = themes.get(theme);
    if (!tokens) throw new Error(`missing theme: ${theme}`);

    console.log(`\n${theme.toUpperCase()}`);
    console.log("  text pairs (min 4.50:1)");
    for (const [fgName, bgName] of TEXT_PAIRS) {
      const fg = tokens.get(fgName);
      const bg = tokens.get(bgName);
      if (!fg) throw new Error(`${theme}: missing --${fgName}`);
      if (!bg) throw new Error(`${theme}: missing --${bgName}`);
      const under = tokens.get("bg") ?? bg;
      const ratio = contrast(parseHex(fg, `--${fgName}`), composite(bg, `--${bgName}`, under));
      checks += 1;
      const ok = ratio >= TEXT_MIN;
      console.log(`    ${ok ? "PASS" : "FAIL"}  --${fgName} on --${bgName}: ${fmt(ratio)}:1`);
      if (!ok) failures.push(`${theme}: --${fgName} on --${bgName} = ${fmt(ratio)}:1 (< ${TEXT_MIN}:1)`);
    }

    console.log("  text on glass over the aurora (min 4.50:1)");
    const bgRaw = tokens.get("bg")!;
    for (const [fgName, glassName] of GLASS_TEXT) {
      const fg = parseHex(tokens.get(fgName)!, `--${fgName}`);
      const glass = tokens.get(glassName);
      if (!glass) throw new Error(`${theme}: missing --${glassName}`);
      for (const auroraName of AURORA) {
        const aurora = tokens.get(auroraName);
        if (!aurora) throw new Error(`${theme}: missing --${auroraName}`);
        const under = composite(aurora, `--${auroraName}`, bgRaw);
        const hex = (rgb: Rgb) => `#${rgb.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
        const ratio = contrast(fg, composite(glass, `--${glassName}`, hex(under)));
        checks += 1;
        const ok = ratio >= TEXT_MIN;
        console.log(`    ${ok ? "PASS" : "FAIL"}  --${fgName} on --${glassName} over --${auroraName}: ${fmt(ratio)}:1`);
        if (!ok) failures.push(`${theme}: --${fgName} on --${glassName} over --${auroraName} = ${fmt(ratio)}:1`);
      }
    }

    console.log("  page text where the aurora reaches, at full strength (min 4.50:1)");
    for (const fgName of BARE_AURORA_TEXT) {
      const fg = parseHex(tokens.get(fgName)!, `--${fgName}`);
      for (const auroraName of AURORA) {
        const ratio = contrast(fg, composite(tokens.get(auroraName)!, `--${auroraName}`, bgRaw));
        checks += 1;
        const ok = ratio >= TEXT_MIN;
        console.log(`    ${ok ? "PASS" : "FAIL"}  --${fgName} on --bg + --${auroraName}: ${fmt(ratio)}:1`);
        if (!ok) failures.push(`${theme}: --${fgName} on --bg + --${auroraName} = ${fmt(ratio)}:1`);
      }
    }

    console.log("  text on gradients, every stop (min 4.50:1)");
    for (const [fgName, stops] of GRADIENT_TEXT) {
      const fg = parseHex(tokens.get(fgName)!, `--${fgName}`);
      for (const stop of stops) {
        const value = tokens.get(stop);
        if (!value) throw new Error(`${theme}: missing --${stop}`);
        const ratio = contrast(fg, parseHex(value, `--${stop}`));
        checks += 1;
        const ok = ratio >= TEXT_MIN;
        console.log(`    ${ok ? "PASS" : "FAIL"}  --${fgName} on --${stop}: ${fmt(ratio)}:1`);
        if (!ok) failures.push(`${theme}: --${fgName} on --${stop} = ${fmt(ratio)}:1`);
      }
    }

    console.log("  control borders (min 3.00:1)");
    for (const [borderName, bgName] of BORDER_PAIRS) {
      const border = tokens.get(borderName);
      const bg = tokens.get(bgName);
      if (!border) throw new Error(`${theme}: missing --${borderName}`);
      if (!bg) throw new Error(`${theme}: missing --${bgName}`);
      const ratio = contrast(parseHex(border, `--${borderName}`), parseHex(bg, `--${bgName}`));
      checks += 1;
      const ok = ratio >= BORDER_MIN;
      console.log(`    ${ok ? "PASS" : "FAIL"}  --${borderName} on --${bgName}: ${fmt(ratio)}:1`);
      if (!ok) failures.push(`${theme}: --${borderName} on --${bgName} = ${fmt(ratio)}:1 (< ${BORDER_MIN}:1)`);
    }
  }

  console.log(`\n${checks} checks across ${THEMES.length} themes`);
  if (failures.length > 0) {
    console.error(`\n${failures.length} contrast failure(s):`);
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exitCode = 1;
    return;
  }
  console.log("All contrast checks passed.");
}

try {
  main();
} catch (error) {
  console.error(`check-contrast: ${(error as Error).message}`);
  process.exitCode = 1;
}
