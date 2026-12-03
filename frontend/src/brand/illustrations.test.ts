import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { allIllustrations } from "./illustrations";

const PUBLIC = resolve(__dirname, "../../public");
const LICENSES = readFileSync(resolve(__dirname, "../../assets/LICENSES.md"), "utf8");

describe("illustration manifest", () => {
  it.each(allIllustrations().map((item) => [item.src, item] as const))("%s exists, in its format, within budget", (src, item) => {
    expect(src.startsWith("/illustrations/")).toBe(true);
    const file = resolve(PUBLIC, `.${src}`);
    const bytes = readFileSync(file);
    if (src.endsWith(".svg")) {
      expect(bytes.toString("utf8")).toContain("<svg");
    } else {
      expect(src.endsWith(".webp") || src.endsWith(".avif")).toBe(true);
      if (src.endsWith(".webp")) expect(bytes.subarray(8, 12).toString("ascii")).toBe("WEBP");
      expect(statSync(file).size).toBeLessThanOrEqual(150 * 1024);
    }
    expect(item.width).toBeGreaterThan(0);
    expect(item.height).toBeGreaterThan(0);
  });

  it("every file is in the license log", () => {
    for (const item of allIllustrations()) expect(LICENSES, item.src).toContain(item.src.replace("/illustrations/", ""));
  });
});
