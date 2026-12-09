import { apiCredentials, apiUrl, authHeaders } from "../lib/apiUrl";
import { ensureFreshSession } from "../api";
import { tokenMode } from "../lib/platform";
import { useEffect, useRef, useState } from "react";

export type LiveStatus = "connecting" | "live" | "polling" | "offline";

export interface LiveEvent<T = unknown> {
  event: string;
  data: T;
}

export interface UseLiveOptions<T> {
  /** SSE event names to listen for (EventSource only delivers named events you subscribe to). */
  events?: string[];
  /** JSON endpoint polled after the stream fails `maxRetries` times in a row. */
  pollUrl?: string;
  pollMs?: number;
  maxRetries?: number;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
  enabled?: boolean;
  onEvent?: (event: LiveEvent<T>) => void;
}

/**
 * Live data with graceful degradation:
 *   1. EventSource on `endpoint`; status "live" once open.
 *   2. On error: close, reconnect after 1s, 2s, 4s ... (capped at maxBackoffMs). A successful
 *      open resets the backoff (the API closes streams every 300 s on purpose).
 *   3. After `maxRetries` consecutive failures -- or when EventSource does not exist -- poll
 *      `pollUrl` every `pollMs` (5 s) instead; each response is delivered as event "poll".
 *      Polling pauses while the tab is hidden and resumes when it is visible again.
 */
export function useLive<T = unknown>(endpoint: string, options: UseLiveOptions<T> = {}) {
  const {
    events = ["message"],
    pollUrl,
    pollMs = 5000,
    maxRetries = 3,
    initialBackoffMs = 1000,
    maxBackoffMs = 30_000,
    enabled = true,
  } = options;
  const [status, setStatus] = useState<LiveStatus>("connecting");
  const [last, setLast] = useState<LiveEvent<T> | null>(null);
  const onEvent = useRef(options.onEvent);
  onEvent.current = options.onEvent;
  const eventKey = events.join(",");

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let source: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let polling = false;
    let inFlight = false;     // a fetch is running: never start a second polling loop

    const deliver = (event: string, data: T) => {
      const item = { event, data };
      setLast(item);
      onEvent.current?.(item);
    };

    const poll = async () => {
      if (disposed || !pollUrl || inFlight) return;
      clearTimeout(pollTimer);
      pollTimer = undefined;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return; // resumes on visible
      inFlight = true;
      try {
        // Token mode (the app) refreshes and adds the bearer token; the web request is unchanged.
        if (tokenMode()) await ensureFreshSession();
        const res = await fetch(apiUrl(pollUrl), {
          credentials: apiCredentials(),
          ...(tokenMode() ? { headers: authHeaders() } : {}),
        });
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as T;
        if (disposed) return;
        setStatus("polling");
        deliver("poll", data);
      } catch {
        if (!disposed) setStatus("offline");
      } finally {
        inFlight = false;
      }
      if (!disposed) pollTimer = setTimeout(poll, pollMs);
    };

    const startPolling = () => {
      if (polling) return;
      polling = true;
      if (!pollUrl) {
        setStatus("offline");
        return;
      }
      void poll();
    };

    const onVisibility = () => {
      // Resume at once on becoming visible -- unless a fetch is already running (it will
      // schedule the next poll itself), so hide/show never stacks a second loop.
      if (polling && document.visibilityState === "visible" && !inFlight) void poll();
    };
    document.addEventListener("visibilitychange", onVisibility);

    const connect = () => {
      if (disposed) return;
      // EventSource cannot send Authorization: Bearer, so token mode (the app) polls instead.
      if (typeof EventSource === "undefined" || tokenMode()) {
        startPolling();
        return;
      }
      setStatus("connecting");
      source = new EventSource(apiUrl(endpoint), {
        withCredentials: apiCredentials() === "include",
      });
      source.onopen = () => {
        failures = 0;
        setStatus("live");
      };
      for (const name of eventKey.split(",")) {
        source.addEventListener(name, (message) => {
          try {
            deliver(name, JSON.parse((message as MessageEvent).data) as T);
          } catch {
            /* a malformed frame is skipped, never fatal */
          }
        });
      }
      source.onerror = () => {
        source?.close();
        source = null;
        failures += 1;
        if (failures > maxRetries) {
          startPolling();
          return;
        }
        const delay = Math.min(maxBackoffMs, initialBackoffMs * 2 ** (failures - 1));
        setStatus("connecting");
        retryTimer = setTimeout(connect, delay);
      };
    };

    connect();
    return () => {
      disposed = true;
      source?.close();
      clearTimeout(retryTimer);
      clearTimeout(pollTimer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [endpoint, eventKey, pollUrl, pollMs, maxRetries, initialBackoffMs, maxBackoffMs, enabled]);

  return { status, last };
}
