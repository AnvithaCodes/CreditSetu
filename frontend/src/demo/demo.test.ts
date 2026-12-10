import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { beatsDue, captionAt, IDLE, progress, reduce, spotlightAt } from "./engine";
import type { FixtureDoc } from "./offline";
import { canonical, fixtureKey, lookup } from "./offlineFixtures";
import { DEMO_SCRIPT, TOTAL_MS } from "./script";

describe("the 90-second script", () => {
  it("adds up to 90 seconds along the agreed path", () => {
    expect(TOTAL_MS).toBe(90_000);
    expect(DEMO_SCRIPT.map((s) => [s.id, s.duration / 1000])).toEqual([
      ["landing", 10], ["theater", 20], ["whatif", 15], ["passport", 10],
      ["officer-feed", 10], ["override", 10], ["fairness", 10], ["close", 5],
    ]);
    for (const step of DEMO_SCRIPT) {
      expect(step.caption.length).toBeGreaterThan(20);
      expect(step.notes.length).toBeGreaterThan(40);
      for (const b of step.beats) expect(b.at).toBeLessThan(step.duration);
    }
  });

  it("never promises approval or shows a probability in a caption", () => {
    for (const step of DEMO_SCRIPT) {
      const words = [step.caption, ...step.beats.map((b) => b.caption ?? "")].join(" ");
      expect(words).not.toMatch(/\d+(\.\d+)?%/);
      expect(words.toLowerCase()).not.toMatch(/will be approved|guaranteed/);
    }
  });
});

describe("tour engine", () => {
  const start = reduce(IDLE, { type: "start" }, DEMO_SCRIPT);

  it("ticks through a step, then moves on; pause holds time", () => {
    let s = reduce(start, { type: "tick", dt: 9_999 }, DEMO_SCRIPT);
    expect([s.index, s.elapsed]).toEqual([0, 9_999]);
    s = reduce(s, { type: "pause" }, DEMO_SCRIPT);
    expect(reduce(s, { type: "tick", dt: 5_000 }, DEMO_SCRIPT).elapsed).toBe(9_999);
    s = reduce(reduce(s, { type: "resume" }, DEMO_SCRIPT), { type: "tick", dt: 1 }, DEMO_SCRIPT);
    expect([s.index, s.elapsed]).toEqual([0, 10_000]); // the end of the step: its last beats fire
    s = reduce(s, { type: "tick", dt: 1 }, DEMO_SCRIPT);
    expect([s.index, s.elapsed]).toEqual([1, 0]);
  });

  it("a long tick stops at the step's end, so no beat is skipped", () => {
    // A slow device (or 6x speed) can deliver one tick worth seconds of tour time.
    const step = DEMO_SCRIPT[0];
    let s = reduce(start, { type: "tick", dt: 60_000 }, DEMO_SCRIPT);
    expect([s.index, s.elapsed]).toEqual([0, step.duration]);
    expect(beatsDue(step, 0, s.elapsed)).toEqual(step.beats.filter((b) => b.at > 0));
    s = reduce(s, { type: "tick", dt: 60_000 }, DEMO_SCRIPT);
    expect([s.index, s.elapsed]).toEqual([1, 0]);
  });

  it("skip, back, restart and the end", () => {
    let s = reduce(start, { type: "skip" }, DEMO_SCRIPT);
    expect(s.index).toBe(1);
    expect(reduce(s, { type: "back" }, DEMO_SCRIPT).index).toBe(0);
    for (let i = 0; i < 10; i += 1) s = reduce(s, { type: "skip" }, DEMO_SCRIPT);
    expect(s.done).toBe(true);
    expect(s.index).toBe(DEMO_SCRIPT.length - 1);
    expect(reduce(s, { type: "tick", dt: 1000 }, DEMO_SCRIPT)).toBe(s);
    s = reduce({ ...s, notes: true }, { type: "restart" }, DEMO_SCRIPT);
    expect([s.index, s.elapsed, s.done, s.notes]).toEqual([0, 0, false, true]);
    expect(reduce(s, { type: "exit" }, DEMO_SCRIPT).running).toBe(false);
    expect(reduce(s, { type: "toggle-notes" }, DEMO_SCRIPT).notes).toBe(false);
  });

  it("fires beats once, in their window, and keeps the latest caption and spotlight", () => {
    const whatif = DEMO_SCRIPT[2];
    expect(beatsDue(whatif, -1, 0).map((b) => b.spotlight)).toEqual([".cs-improve__whatif"]);
    expect(beatsDue(whatif, 0, 2_000).map((b) => b.action)).toEqual(["move-whatif"]);
    expect(beatsDue(whatif, 2_000, 4_000)).toEqual([]);
    expect(spotlightAt(whatif, 6_000)).toBe(".cs-improve__people");
    expect(captionAt(whatif, 1_000)).toBe(whatif.caption);
    expect(captionAt(whatif, 6_000)).toMatch(/dot moves/);
    expect(progress({ ...start, index: 1, elapsed: 5_000 }, DEMO_SCRIPT)).toBeCloseTo(15 / 90, 6);
  });
});

describe("offline fixtures", () => {
  const doc = {
    responses: {
      "GET /api/applicants?limit=50": [1],
      "GET /api/ledger/entries?limit=60&table=score_logs": { ok: 1 },
      [`POST /api/whatif#${canonical({ b: 2, a: 1.0000001 })}`]: { moved: true },
      "POST /api/whatif": { moved: false },
    },
  } as unknown as FixtureDoc;

  it("keys by method, path and sorted query", () => {
    expect(fixtureKey("get", "/api/ledger/entries?table=score_logs&limit=60")).toBe("GET /api/ledger/entries?limit=60&table=score_logs");
    expect(lookup(doc, "GET", "/api/ledger/entries?table=score_logs&limit=60")).toEqual({ ok: 1 });
    expect(lookup(doc, "GET", "/api/applicants?limit=50")).toEqual([1]);
    expect(lookup(doc, "GET", "/api/unknown")).toBeNull();
  });

  it("matches a what-if by its canonical body, else the applicant's own", () => {
    expect(canonical({ b: 2.0, a: 1 })).toBe('{"a":1,"b":2}');
    expect(lookup(doc, "POST", "/api/whatif", JSON.stringify({ a: 1, b: 2 }))).toEqual({ moved: true });
    expect(lookup(doc, "POST", "/api/whatif", JSON.stringify({ a: 9 }))).toEqual({ moved: false });
  });

  it("answers the Platform pages per signed-in account, then the shared answer", () => {
    const scoped = {
      responses: {
        "GET /api/platform/enterprises#asha": [{ id: 1, owner: "asha" }],
        "GET /api/platform/enterprises#rohan": [{ id: 1 }, { id: 2 }],
        "GET /api/platform/enterprises": [],
        "GET /api/platform/model-card": { shared: true },
      },
    } as unknown as FixtureDoc;
    expect(lookup(scoped, "GET", "/api/platform/enterprises", null, "asha")).toEqual([{ id: 1, owner: "asha" }]);
    expect(lookup(scoped, "GET", "/api/platform/enterprises", null, "rohan")).toHaveLength(2);
    expect(lookup(scoped, "GET", "/api/platform/enterprises", null, "meera")).toEqual([]);
    expect(lookup(scoped, "GET", "/api/platform/model-card", null, "AD-100")).toEqual({ shared: true });
  });

  it("leaves today's date out of the key", () => {
    expect(fixtureKey("GET", "/api/platform/enterprises/1/portfolio?as_of=2026-12-10")).toBe("GET /api/platform/enterprises/1/portfolio");
    expect(fixtureKey("GET", "/api/x?as_of=2026-12-10&page=2")).toBe("GET /api/x?page=2");
  });
});

describe("the bundled fixtures cover every role", () => {
  // The real file the app ships (public/demo/fixtures.json), recorded by scripts/record_demo_fixtures.py.
  const bundled = JSON.parse(readFileSync(resolve(__dirname, "../../public/demo/fixtures.json"), "utf-8")) as FixtureDoc;

  it.each(["asha", "rohan", "meera", "AD-100"])("signs %s in offline", (persona) => {
    expect(bundled.responses[`GET /api/auth/me#${persona}`]).toBeTruthy();
    expect(lookup(bundled, "GET", "/api/platform/auth/me", null, persona)).toBeTruthy();
  });

  it.each([
    ["rohan", "/api/officer/attention"],
    ["rohan", "/api/audit?limit=20"],
    ["meera", "/api/research/claims"],
    ["meera", "/api/model-card"],
    ["rohan", "/api/platform/cohorts"],
    ["rohan", "/api/platform/workflows/1"],
    ["rohan", "/api/platform/enterprises/1/portfolio?as_of=2030-01-01"],
    ["AD-100", "/api/platform/policies"],
    ["meera", "/api/platform/admin/tables"],
    ["asha", "/api/platform/enterprises"],
    ["asha", "/api/platform/newsroom/feed"],
  ])("%s: %s", (persona, url) => {
    expect(lookup(bundled, "GET", url, null, persona)).not.toBeNull();
  });
});
