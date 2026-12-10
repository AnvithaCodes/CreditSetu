import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/* The start-up check (offline.ts): online, waking (with its two buttons), and the fallback to the
 * bundled demo data. The module keeps one probe per page, so each test loads a fresh copy. */

type Offline = typeof import("./offline");

const FIXTURES = { recorded_at: "2026-12-03T11:30:58+00:00", model_version: "m", seed: "s", note: "", whatif_move: { feature: "f", fraction: 0.1 }, responses: {} };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** A fetch whose /api/health answers come from `health` (one function call per request). */
function mockFetch(health: (n: number, signal: AbortSignal) => Promise<Response>) {
  let calls = 0;
  const fn = vi.fn((url: string, init?: RequestInit) => {
    if (url === "/demo/fixtures.json") return Promise.resolve(json(FIXTURES));
    if (url === "/api/health") return health(calls++, init!.signal!);
    return Promise.reject(new Error(`unexpected ${url}`));
  });
  vi.stubGlobal("fetch", fn);
  return { healthCalls: () => calls };
}

/** Never answers until aborted (a sleeping server holding the request). */
function hang(signal: AbortSignal): Promise<Response> {
  return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
}

const healthy = { status: "healthy", demo: { mode: true, read_only: true } };

async function load(): Promise<Offline> {
  vi.resetModules();
  vi.doMock("./offlineFixtures", () => ({ installFixtures: vi.fn() }));
  return import("./offline");
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.doUnmock("./offlineFixtures");
});

describe("start-up check", () => {
  it("goes online at once when the server answers, with the demo flags", async () => {
    mockFetch(() => Promise.resolve(json(healthy)));
    const m = await load();
    const s = await m.probeApi();
    expect(s).toMatchObject({ api: "online", demoMode: true, readOnly: true, fixtures: false, wakingSince: null });
  });

  it("shows the waking state for a slow server, then goes online when it answers", async () => {
    mockFetch((n, signal) => (n === 0 ? hang(signal) : Promise.resolve(json(healthy))));
    const m = await load();
    const done = m.probeApi();
    await vi.advanceTimersByTimeAsync(m.WAKE_AFTER_MS - 100);
    expect(m.getDemoStatus().api).toBe("checking");
    await vi.advanceTimersByTimeAsync(200);
    expect(m.getDemoStatus().api).toBe("waking");
    await vi.advanceTimersByTimeAsync(24_000); // the first request times out (20 s), 3 s later the second answers
    const s = await done;
    expect(s.api).toBe("online");
    expect(s.wakingSince).not.toBeNull();
  });

  it("keeps asking through 502s while the platform wakes the instance", async () => {
    const f = mockFetch((n) => Promise.resolve(n < 3 ? json({ detail: "bad gateway" }, 502) : json(healthy)));
    const m = await load();
    const done = m.probeApi();
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await done).api).toBe("online");
    expect(f.healthCalls()).toBe(4);
  });

  it("falls back to the demo data after a minute", async () => {
    mockFetch((_, signal) => hang(signal));
    const m = await load();
    const done = m.probeApi();
    await vi.advanceTimersByTimeAsync(m.WAKE_LIMIT_MS + 1_000);
    const s = await done;
    expect(s).toMatchObject({ api: "offline", fixtures: true, readOnly: true, recordedAt: FIXTURES.recorded_at });
  });

  it("'Try again now' asks again at once", async () => {
    const f = mockFetch((n, signal) => (n === 0 ? hang(signal) : Promise.resolve(json(healthy))));
    const m = await load();
    const done = m.probeApi();
    await vi.advanceTimersByTimeAsync(m.WAKE_AFTER_MS + 100);
    expect(m.getDemoStatus().api).toBe("waking");
    m.retryNow();
    await vi.advanceTimersByTimeAsync(0);
    expect((await done).api).toBe("online");
    expect(f.healthCalls()).toBe(2);
  });

  it("'Use demo data now' stops waiting", async () => {
    mockFetch((_, signal) => hang(signal));
    const m = await load();
    const done = m.probeApi();
    await vi.advanceTimersByTimeAsync(m.WAKE_AFTER_MS + 100);
    m.switchToDemoData();
    await vi.advanceTimersByTimeAsync(0);
    expect((await done).fixtures).toBe(true);
  });

  it.each([
    ["404 (a static host without the API)", () => new Response("not found", { status: 404 })],
    ["an HTML page (a static host's SPA fallback)", () => new Response("<!doctype html>", { status: 200, headers: { "Content-Type": "text/html" } })],
  ])("goes straight to the demo data on %s", async (_, answer) => {
    const f = mockFetch(() => Promise.resolve(answer()));
    const m = await load();
    const s = await m.probeApi();
    expect(s.fixtures).toBe(true);
    expect(s.wakingSince).toBeNull();
    expect(f.healthCalls()).toBe(1);
  });
});

describe("offline fixtures and silent optional reads", () => {
  it("bundles GET /api/research/comprehension, /api/public/summary, and /api/public/verify", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const doc = JSON.parse(readFileSync(resolve(__dirname, "../../public/demo/fixtures.json"), "utf-8")) as {
      responses: Record<string, unknown>;
    };
    const { lookup } = await import("./offlineFixtures");

    expect(lookup(doc as never, "GET", "/api/research/comprehension", null, "meera")).toMatchObject({
      total_responses: expect.any(Number),
      by_language: expect.any(Array),
      anonymised: true,
    });
    expect(lookup(doc as never, "GET", "/api/public/summary", null, null)).toMatchObject({
      total_scores: expect.any(Number),
    });
    const verifyKey = Object.keys(doc.responses).find((k) => k.startsWith("GET /api/public/verify/"));
    expect(verifyKey).toBeTruthy();
    expect(lookup(doc as never, "GET", verifyKey!.slice(4), null, null)).toMatchObject({
      status: "verified",
      valid: true,
    });
  });

  it("does not emit a global failure toast when api.comprehensionReport fails", async () => {
    vi.resetModules();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response(JSON.stringify({ detail: "unavailable" }), { status: 503 }))),
    );
    const { dismissApiFailure, getApiFailure } = await import("../lib/apiErrors");
    dismissApiFailure();
    const { api } = await import("../api");
    await expect(api.comprehensionReport()).rejects.toThrow();
    expect(getApiFailure()).toBeNull();
  });

  it("answers /api/auth/otp/status and bearer offline:<persona> in offline mode", async () => {
    vi.resetModules();
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const doc = JSON.parse(readFileSync(resolve(__dirname, "../../public/demo/fixtures.json"), "utf-8"));
    const { installFixtures } = await import("./offlineFixtures");
    installFixtures(doc);

    const otpRes = await fetch("/api/auth/otp/status");
    expect(otpRes.status).toBe(200);
    expect(await otpRes.json()).toMatchObject({ available: false, read_only: true });

    const meRes = await fetch("/api/auth/me", { headers: { Authorization: "Bearer offline:meera" } });
    expect(meRes.status).toBe(200);
    expect(await meRes.json()).toMatchObject({ demo: "meera", role: "researcher" });
  });

  it("answers officer observatory and legal chat endpoints offline without 503", async () => {
    vi.resetModules();
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const doc = JSON.parse(readFileSync(resolve(__dirname, "../../public/demo/fixtures.json"), "utf-8"));
    const legal = JSON.parse(readFileSync(resolve(__dirname, "../../public/demo/legal-corpus.json"), "utf-8"));
    const { lookup } = await import("./offlineFixtures");

    for (const eid of [1, 2, 3, 4, 5, 6]) {
      expect(lookup(doc, "GET", `/api/platform/enterprises/${eid}/assessments`, null, "rohan")).toBeInstanceOf(Array);
      expect(lookup(doc, "GET", `/api/platform/enterprises/${eid}/optimisations`, null, "rohan")).toBeInstanceOf(Array);
    }
    expect(lookup(doc, "POST", "/api/platform/observatory/explore", JSON.stringify({ name: "Custom run" }), "rohan")).toMatchObject({
      name: "Custom run",
    });
    expect(lookup(doc, "POST", "/api/platform/feature-space", "{}", "rohan")).toMatchObject({
      points: expect.any(Array),
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response(JSON.stringify(legal), { status: 200, headers: { "Content-Type": "application/json" } }))),
    );
    const { answerLegalQuestion } = await import("./offlineLegal");
    const ans = (await answerLegalQuestion(doc, JSON.stringify({ question: "What cooling-off period applies to a digital loan?", as_of: "2026-12-10" }))) as {
      answer: { mode: string; evidence: Array<{ label: string }> };
    };
    expect(ans.answer.mode).toBe("evidence");
    expect(ans.answer.evidence.length).toBeGreaterThan(0);
    expect(ans.answer.evidence[0].label).toMatch(/Cooling-off/i);

    expect(
      lookup(doc, "GET", "/api/platform/legal/chat/compare?earlier=rbi-cf-2026-04&later=rbi-cf-2026-10", null, "rohan"),
    ).toMatchObject({
      count: 2,
      changes: expect.any(Array),
    });
    expect(
      lookup(doc, "GET", "/api/platform/newsroom/observations/FP.CPI.TOTL.ZG/2024", null, "rohan"),
    ).toMatchObject({
      value: expect.any(Number),
    });
    const kishor = lookup(doc, "GET", "/api/platform/schemes?amount=200000&repaid_tarun=false", null, "rohan") as Array<{
      id: string;
      matches: boolean;
    }>;
    expect(kishor.find((s) => s.id === "kishor")?.matches).toBe(true);
    expect(kishor.find((s) => s.id === "shishu")?.matches).toBe(false);
  });
});
