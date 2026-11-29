import css from "../design/tokens.css?raw";
import { describe, expect, it } from "vitest";
import { BUDGET, DISTANCE, EASE, MOTION, PRESS_SCALE, SCALE_FROM, SPRING, sequenceLength, staggerFor, staggerDelay } from ".";

/** First declaration of `name` in the :root block of tokens.css. */
function token(name: string): string {
  const m = css.match(new RegExp(`${name}:\\s*([^;]+);`));
  if (!m) throw new Error(`token ${name} missing`);
  return m[1].trim();
}

describe("motion tokens", () => {
  it("mirrors every --motion-* duration in tokens.css", () => {
    for (const [name, ms] of Object.entries(MOTION)) expect(token(`--motion-${name}`)).toBe(`${ms}ms`);
  });

  it("mirrors easings, springs, distances and the press scale", () => {
    const bezier = (n: string) =>
      token(n).replace(/cubic-bezier\(|\)/g, "").split(",").map((v) => Number(v.trim()));
    expect(bezier("--ease")).toEqual([...EASE.standard]);
    expect(bezier("--ease-out")).toEqual([...EASE.out]);
    expect(bezier("--ease-in-out")).toEqual([...EASE.inOut]);
    expect(Number(token("--spring-snappy-stiffness"))).toBe(SPRING.snappy.stiffness);
    expect(Number(token("--spring-snappy-damping"))).toBe(SPRING.snappy.damping);
    expect(Number(token("--spring-gentle-stiffness"))).toBe(SPRING.gentle.stiffness);
    expect(Number(token("--spring-gentle-damping"))).toBe(SPRING.gentle.damping);
    expect(token("--motion-rise")).toBe("var(--space-2)");
    expect(token("--space-2")).toBe(`${DISTANCE.rise}px`);
    expect(token("--motion-lift")).toBe(`${DISTANCE.lift}px`);
    expect(Number(token("--motion-press"))).toBe(PRESS_SCALE);
    expect(Number(token("--motion-scale-from"))).toBe(SCALE_FROM);
  });

  it("keeps every preset inside its budget", () => {
    for (const ms of [MOTION.fast, MOTION.base, MOTION.page, MOTION.shared]) expect(ms).toBeLessThan(BUDGET.ui);
    expect(MOTION.chart).toBeLessThanOrEqual(BUDGET.chart);
    expect(MOTION.hero).toBeLessThanOrEqual(BUDGET.hero);
  });

  it("zeroes every duration under reduced motion -- the OS media query AND the in-app attribute", () => {
    const os = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"), css.indexOf('[data-motion="reduce"]'));
    const app = css.slice(css.indexOf('[data-motion="reduce"]'));
    for (const block of [os, app]) {
      for (const name of ["fast", "base", "slow", "page", "shared", "stagger", "chart", "hero"]) {
        expect(block).toContain(`--motion-${name}: 0ms;`);
      }
    }
  });

  it("only src/motion imports framer-motion (motion only via src/motion)", () => {
    const files = import.meta.glob("../**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    const offenders = Object.entries(files)
      .filter(([path, src]) => !path.startsWith("./") && !path.includes("/motion/") && /from "framer-motion"/.test(src))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });

  it.each([1, 2, 5, 9, 12, 30])("a %i-item sequence stays inside the 400ms UI budget", (n) => {
    expect(sequenceLength(n)).toBeLessThan(BUDGET.ui);
    expect(staggerFor(n)).toBeGreaterThanOrEqual(0);
    expect(MOTION.page + staggerDelay(n) * Math.max(0, n - 1)).toBeLessThan(BUDGET.ui);
  });
});
