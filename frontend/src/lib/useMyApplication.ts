import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../api";
import { useAuth } from "../auth";
import { cacheApplication, cachedApplication, type MyApplication } from "./myApplication";
import { loanCacheKey, useSelectedLoan } from "./selectedLoan";

export type AppPhase = "loading" | "ready" | "empty" | "unlinked" | "error";

/**
 * The signed-in applicant's own application and the model card, for every applicant page.
 * Renders from the session cache at once when there is one, then refreshes. Never falls back
 * to another applicant: no linked application is its own state ("unlinked").
 */
export function useMyApplication() {
  const { session } = useAuth();
  // The cache key: the signed-in account (the API itself decides whose application "me" is).
  const identity = session?.id ?? null;
  const [loan] = useSelectedLoan(identity);
  const cacheKey = loanCacheKey(identity, loan);
  const initial = cachedApplication(cacheKey);
  const [data, setData] = useState<MyApplication | null>(initial);
  const [phase, setPhase] = useState<AppPhase>(initial ? (initial.detail.history.length ? "ready" : "empty") : "loading");
  const [error, setError] = useState("");
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!identity) {
      setPhase("unlinked");
      return;
    }
    let alive = true;
    Promise.all([api.myApplicant(loan), api.modelCard()]).then(
      ([detail, card]) => {
        if (!alive) return;
        const next = { detail, card };
        cacheApplication(cacheKey, next);
        setData(next);
        setPhase(detail.history.length ? "ready" : "empty");
      },
      (cause: unknown) => {
        if (!alive) return;
        if (cause instanceof ApiError && cause.status === 404) setPhase("unlinked");
        else {
          setError(cause instanceof Error ? cause.message : "");
          setPhase((current) => (current === "ready" ? current : "error"));
        }
      },
    );
    return () => {
      alive = false;
    };
  }, [identity, loan, cacheKey, nonce]);

  const reload = useCallback(() => {
    setPhase((current) => (current === "ready" ? current : "loading"));
    setNonce((n) => n + 1);
  }, []);

  const score = data?.detail.history[data.detail.history.length - 1] ?? null;
  return { identity, session, data, score, phase, error, reload };
}
