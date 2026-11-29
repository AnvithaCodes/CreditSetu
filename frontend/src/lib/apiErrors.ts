/* A tiny store for failed API reads. api.ts reports every GET that fails with a network
 * error or a 5xx; the ApiErrorToasts host shows one toast with Retry, which bumps `epoch` so
 * the current route remounts and reads again. 4xx answers are expected states (not linked,
 * no decision yet), shown by the pages themselves, never toasted. */

export interface ApiFailure {
  id: number;
  method: string;
  path: string;
  status: number | null;
  message: string;
}

let failure: ApiFailure | null = null;
let epoch = 0;
let nextId = 1;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((fn) => fn());

export function reportApiFailure(f: Omit<ApiFailure, "id">): void {
  failure = { ...f, id: nextId++ };
  notify();
}

export function dismissApiFailure(): void {
  failure = null;
  notify();
}

export function retryAll(): void {
  failure = null;
  epoch += 1;
  notify();
}

export const getApiFailure = () => failure;
export const getRetryEpoch = () => epoch;
export function subscribeApiFailures(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Toast-worthy: a read that never got an answer, or got a server error. */
export function shouldToast(method: string, status: number | null): boolean {
  return method.toUpperCase() === "GET" && (status === null || status >= 500);
}
