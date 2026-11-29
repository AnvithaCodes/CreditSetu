import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function mockMedia(reduce: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: reduce && query.includes("reduce"),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

async function fresh() {
  vi.resetModules();
  return import("./preferences");
}

// Each test re-imports the module after resetModules(); under a loaded machine that import
// alone can exceed the 5s default, and a late import then leaks into the next test.
describe("reduced motion: OS setting, in-app switch, ?motion=off", { timeout: 30_000 }, () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, "", "/");
    delete document.documentElement.dataset.motion;
    mockMedia(false);
  });
  afterEach(() => vi.restoreAllMocks());

  it("is off by default and on with the OS setting", async () => {
    let p = await fresh();
    expect(p.isMotionReduced()).toBe(false);
    mockMedia(true);
    p = await fresh();
    p.installMotionPreferences();
    expect(p.isMotionReduced()).toBe(true);
    expect(document.documentElement.dataset.motion).toBe("reduce");
  });

  it("the in-app switch is persisted, live, and mirrored onto <html>", async () => {
    const p = await fresh();
    p.installMotionPreferences();
    const { result } = renderHook(() => [p.useReducedMotionSafe(), p.useAppReduceMotion()]);
    expect(result.current).toEqual([false, false]);
    act(() => p.setAppReduceMotion(true));
    expect(result.current).toEqual([true, true]);
    expect(localStorage.getItem("creditsetu-reduce-motion")).toBe("1");
    expect(document.documentElement.dataset.motion).toBe("reduce");
    act(() => p.setAppReduceMotion(false));
    expect(result.current).toEqual([false, false]);
    expect(document.documentElement.dataset.motion).toBeUndefined();

    localStorage.setItem("creditsetu-reduce-motion", "1");
    const reloaded = await fresh();
    expect(reloaded.isMotionReduced()).toBe(true);          // survives a reload
  });

  it("?motion=off reduces motion for the rest of the tab session", async () => {
    window.history.replaceState(null, "", "/home?motion=off");
    let p = await fresh();
    p.installMotionPreferences();
    expect(p.isMotionReduced()).toBe(true);
    window.history.replaceState(null, "", "/result");         // client-side navigation
    p = await fresh();
    expect(p.isMotionReduced()).toBe(true);
    window.history.replaceState(null, "", "/result?motion=on");
    p = await fresh();
    expect(p.isMotionReduced()).toBe(false);
  });
});
