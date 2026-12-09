import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * B15: dependency hygiene. Runtime dependencies are what ships to browsers; build and test
 * tools belong in devDependencies. Patched minimums close the advisories npm audit reported
 * (react-router open redirect / SSR injection, postcss XSS + file read, i18next DoS).
 */
const pkg = JSON.parse(readFileSync(resolve(__dirname, "../package.json"), "utf8"));
const lock = JSON.parse(readFileSync(resolve(__dirname, "../package-lock.json"), "utf8"));
const installed = (name: string): string => lock.packages[`node_modules/${name}`]?.version ?? "0.0.0";
const atLeast = (version: string, min: string) => {
  const a = version.split(".").map(Number), b = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return true;
};

describe("dependency hygiene", () => {
  it.each([
    ["react-router-dom", "7.18.7"],
    ["react-router", "7.18.7"],
    ["i18next", "27.2.10"],
    ["postcss", "8.5.34"],
  ])("%s is at least the patched %s", (name, min) => {
    expect(atLeast(installed(name), min)).toBe(true);
  });

  it("build and test tools are devDependencies", () => {
    for (const tool of ["@axe-core/playwright", "lighthouse", "vite", "rollup-plugin-visualizer",
                        "vitest", "typescript", "tsx", "@playwright/test"]) {
      expect(pkg.dependencies?.[tool], tool).toBeUndefined();
      expect(pkg.devDependencies?.[tool], tool).toBeDefined();
    }
  });

  it("has no unused styling toolchain (no Tailwind config; class names are plain CSS)", () => {
    // postcss itself still arrives through vite (its patched minimum is checked above).
    for (const name of ["tailwindcss", "autoprefixer", "postcss", "tailwind-merge", "clsx", "class-variance-authority"]) {
      expect({ ...pkg.dependencies, ...pkg.devDependencies }, name).not.toHaveProperty(name);
    }
  });

  it("does not depend on the unused Plotly bundle", () => {
    expect({ ...pkg.dependencies, ...pkg.devDependencies }).not.toHaveProperty("plotly.js-gl3d-dist-min");
  });
});
