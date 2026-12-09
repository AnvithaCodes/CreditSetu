import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLive } from "./useLive";

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  listeners: Record<string, (m: { data: string }) => void> = {};
  closed = false;
  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(name: string, fn: (m: { data: string }) => void) {
    this.listeners[name] = fn;
  }
  close() {
    this.closed = true;
  }
  emit(name: string, data: unknown) {
    this.listeners[name]?.({ data: JSON.stringify(data) });
  }
}

const latest = () => FakeEventSource.instances[FakeEventSource.instances.length - 1];

describe("useLive", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeEventSource.instances = [];
    vi.stubGlobal("EventSource", FakeEventSource);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("goes live on open and delivers named events", () => {
    const seen: unknown[] = [];
    const { result } = renderHook(() =>
      useLive("/api/stream/decisions", { events: ["decision"], onEvent: (e) => seen.push(e) }),
    );
    expect(result.current.status).toBe("connecting");
    const es = FakeEventSource.instances[0];
    act(() => es.onopen?.());
    expect(result.current.status).toBe("live");
    act(() => es.emit("decision", { score_id: 7 }));
    expect(seen).toEqual([{ event: "decision", data: { score_id: 7 } }]);
    expect(result.current.last).toEqual({ event: "decision", data: { score_id: 7 } });
  });

  it("reconnects with exponential backoff and resets after a successful open", () => {
    renderHook(() => useLive("/s", { events: ["decision"], maxRetries: 5 }));
    const fail = () => act(() => latest().onerror?.());
    fail();
    expect(FakeEventSource.instances).toHaveLength(1);
    act(() => vi.advanceTimersByTime(999));
    expect(FakeEventSource.instances).toHaveLength(1);
    act(() => vi.advanceTimersByTime(1));                 // 1s
    expect(FakeEventSource.instances).toHaveLength(2);
    fail();
    act(() => vi.advanceTimersByTime(1999));
    expect(FakeEventSource.instances).toHaveLength(2);
    act(() => vi.advanceTimersByTime(1));                 // 2s
    expect(FakeEventSource.instances).toHaveLength(3);
    act(() => latest().onopen?.());
    fail();
    act(() => vi.advanceTimersByTime(1000));              // back to 1s after an open
    expect(FakeEventSource.instances).toHaveLength(4);
  });

  it("falls back to 5s polling after repeated failures, and pauses polling while hidden", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ total_scores: 3 })));
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() =>
      useLive("/s", { events: ["decision"], pollUrl: "/api/portfolio/summary", maxRetries: 2 }),
    );
    for (let i = 0; i < 3; i += 1) {
      act(() => latest().onerror?.());
      await act(async () => vi.advanceTimersByTime(30_000));
    }
    expect(fetchMock).toHaveBeenCalledWith("/api/portfolio/summary", { credentials: "same-origin" });
    expect(result.current.status).toBe("polling");
    expect(result.current.last).toEqual({ event: "poll", data: { total_scores: 3 } });
    const calls = fetchMock.mock.calls.length;
    await act(async () => vi.advanceTimersByTime(5000));
    expect(fetchMock.mock.calls.length).toBe(calls + 1);

    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    await act(async () => vi.advanceTimersByTime(15_000));
    const hiddenCalls = fetchMock.mock.calls.length;
    await act(async () => vi.advanceTimersByTime(15_000));
    expect(fetchMock.mock.calls.length).toBe(hiddenCalls);  // nothing while hidden
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(fetchMock.mock.calls.length).toBe(hiddenCalls + 1);
  });

  it("polls straight away when EventSource does not exist", async () => {
    vi.stubGlobal("EventSource", undefined);
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useLive("/s", { pollUrl: "/poll" }));
    await act(async () => vi.advanceTimersByTime(0));
    expect(fetchMock).toHaveBeenCalledWith("/poll", { credentials: "same-origin" });
    expect(result.current.status).toBe("polling");
  });
});

describe("useLive polling never stacks loops", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  });

  it("hide/show while a fetch is in flight does not start a second loop", async () => {
    let release: (() => void) | null = null;
    const fetchMock = vi.fn().mockImplementation(
      () => new Promise<Response>((resolve) => (release = () => resolve(new Response("{}")))),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { unmount } = renderHook(() => useLive("/s", { pollUrl: "/poll" }));
    await act(async () => vi.advanceTimersByTime(0));
    expect(fetchMock).toHaveBeenCalledTimes(1);                 // first fetch in flight
    for (const state of ["hidden", "visible", "hidden", "visible"]) {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
      await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);                 // no extra loop started
    await act(async () => release?.());
    await act(async () => vi.advanceTimersByTime(5000));
    expect(fetchMock).toHaveBeenCalledTimes(2);                 // exactly one loop continues
    await act(async () => release?.());
    await act(async () => vi.advanceTimersByTime(5000));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    unmount();
    await act(async () => release?.());
    await act(async () => vi.advanceTimersByTime(20_000));
    expect(fetchMock).toHaveBeenCalledTimes(3);                 // unmount stops it
  });
});
