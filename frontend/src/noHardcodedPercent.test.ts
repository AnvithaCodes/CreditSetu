import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every number a page shows comes from an API response or the claims registry. This fails if a
 * percentage is typed into a page component: in JSX text, or in a string with words in it
 * ("94.2% accuracy"). Allowed: CSS values (width: "100%", calc(...)), and the stated 95%
 * confidence LEVEL of an interval ("95% CI", "95% range"), which is a method parameter, not a
 * result. Computed values (`${pct(x)}`, {Math.round(v * 100)}%) never match.
 */
const ROOT = __dirname;
const DIRS = ["pages", "platform", "components", "landing", "brand", "design"];
const CONFIDENCE_LEVEL = /\b95%\s*(?:CI|confidence|interval|range|repayment range|Wilson)/gi;
const CSS = /calc\(|px\b|var\(|translate|scale|rotate|deg\b|repeat\(|minmax|gradient|\bvw\b|\bvh\b|^[\d.\s%,-]+$/;
const JSX_TEXT = />([^<>{};=]*?\d+(?:\.\d+)?\s?%[^<>{};=]*?)</g;
const STRING = /(["'`])((?:(?!\1)[^\\n]|\.)*?\d+(?:\.\d+)?\s?%(?:(?!\1)[^\\n]|\.)*?)\1/g;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return files(full);
    return full.endsWith(".tsx") && !full.endsWith(".test.tsx") ? [full] : [];
  });
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, (m) => " ".repeat(m.length));
}

function literalPercents(source: string): string[] {
  const code = stripComments(source);
  const found: string[] = [];
  for (const m of code.matchAll(JSX_TEXT)) {
    const text = m[1].replace(CONFIDENCE_LEVEL, "");
    if (/\d+(?:\.\d+)?\s?%/.test(text)) found.push(m[1].trim());
  }
  for (const m of code.matchAll(STRING)) {
    const text = m[2];
    if (!/[A-Za-z]/.test(text) || CSS.test(text)) continue;
    if (/\d+(?:\.\d+)?\s?%/.test(text.replace(CONFIDENCE_LEVEL, "").replace(/\$\{[^}]*\}%?/g, ""))) found.push(text);
  }
  return found;
}

describe("no hard-coded percentages in pages", () => {
  const all = DIRS.flatMap((dir) => files(resolve(ROOT, dir)));

  it.each(all.map((file) => [relative(ROOT, file)]))("%s", (file) => {
    expect(literalPercents(readFileSync(resolve(ROOT, file), "utf8"))).toEqual([]);
  });

  it("catches the kinds of figures it exists for", () => {
    expect(literalPercents(`<p>Accuracy 94.2% on the test set</p>`)).toHaveLength(1);
    expect(literalPercents(`const label = "Group gap: 2.8%";`)).toHaveLength(1);
    expect(literalPercents(`<Pill>82% chance of repayment</Pill>`)).toHaveLength(1);
  });

  it("allows CSS, computed values and the stated confidence level", () => {
    expect(literalPercents(`<div style={{ width: "100%", height: "calc(100% - 8px)" }} />`)).toEqual([]);
    expect(literalPercents("const s = `${pct(x)} of applicants`;")).toEqual([]);
    expect(literalPercents(`<span>{Math.round(v * 100)}%</span>`)).toEqual([]);
    expect(literalPercents(`<p>A 95% range, never one exact number.</p>`)).toEqual([]);
    expect(literalPercents("const ci = `95% CI [${lo}, ${hi}]`;")).toEqual([]);
  });
});
