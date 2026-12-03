import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Platform pages are built from the design system: form controls are DS components
 * (Input, Select, Textarea, Checkbox, Switch, Slider) and tables are DataTable. A raw
 * element is allowed only when it carries a design-system class (the enterprise combobox).
 */
const dir = __dirname;
const files = readdirSync(dir).filter((f) => f.endsWith(".tsx") && !f.endsWith(".test.tsx"));
const RAW = /<(input|select|textarea|table)\b((?:\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}|"[^"]*"|[^>{"])*)>/g;

describe("Platform pages use the design system", () => {
  it.each(files)("%s has no raw input, select, textarea or table", (file) => {
    const source = readFileSync(resolve(dir, file), "utf8");
    const raw = [...source.matchAll(RAW)].filter((m) => !/className=\{?["`][^"`]*\bcs-/.test(m[2]));
    expect(raw.map((m) => `<${m[1]}${m[2].slice(0, 60)}>`)).toEqual([]);
  });

  it("no hand-rolled segment tabs remain (plat-segments)", () => {
    for (const file of files) {
      const source = readFileSync(resolve(dir, file), "utf8");
      expect(source.includes('className="plat-segments"'), file).toBe(false);
    }
  });

  it("legacy element rules never restyle design-system components", () => {
    const css = readFileSync(resolve(dir, "platform.css"), "utf8");
    for (const element of ["button", "input", "select", "textarea", "label", "a"]) {
      const unscoped = new RegExp(`\\.plat-shell ${element}(?![\\w:-]*:not\\(\\[class\\*="cs-"\\]\\))[\\s,{:]`);
      expect(unscoped.test(css), element).toBe(false);
    }
  });
});
