import { apiCredentials, apiUrl, authHeaders } from "../lib/apiUrl";
import { useCallback, useEffect, useRef, useState } from "react";
import { refreshSession } from "../api";

/*
 * The enterprise platform's fetch layer, without UI: PlatformAccess (in the app shell) and
 * PageTranslation use it, and client.tsx re-exports it for the workspace pages.
 */

export const API = "/api/platform";
export type Row = Record<string, unknown> & { id: number };
export type Enterprise = Row & { name: string; district: string; state: string; sector: string };
export type User = { id: number; display_name: string; role: string; email: string };

const registryChange = "creditsetu-registry-change";
const registryPath = /^\/enterprises(?:\/\d+)?$/;

/** A readable sentence for any FastAPI error body: text, validation rows, or import rows. */
export function describeError(detail: unknown): string {
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) return detail.map(row => {
    if (typeof row === "string") return row;
    if (row && typeof row === "object") {
      const r = row as { loc?: string[]; msg?: string; line?: number; problems?: string[]; detail?: unknown };
      if (r.msg) return (r.loc?.slice(-1)[0] || "Input") + ": " + r.msg;
      if (r.line !== undefined) return "Line " + r.line + ": " + (r.problems?.join("; ") || describeError(r.detail) || "invalid row");
    }
    return "Invalid input";
  }).join(" · ");
  if (detail && typeof detail === "object") {
    const d = detail as { message?: string; errors?: unknown };
    if (d.message) return d.message + (d.errors ? " — " + describeError(d.errors) : "");
  }
  return "";
}

export async function call<T>(path: string, method = "GET", body?: unknown, base = API): Promise<T> {
  const send = () => fetch(apiUrl(base + path), {
    method,
    credentials: apiCredentials(),
    headers: { ...authHeaders(), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let response = await send();
  if (response.status === 401 && base === API && await refreshSession()) response = await send();
  if (!response.ok) {
    const info = await response.json().catch(() => ({}));
    throw new Error(describeError(info.detail) || "Request failed (" + response.status + ")");
  }
  if (base === API && ["POST", "PUT", "DELETE"].includes(method) && registryPath.test(path)) {
    window.dispatchEvent(new Event(registryChange));
    try { localStorage.setItem(registryChange, String(Date.now())); } catch { /* Same-tab refresh still works. */ }
  }
  if (response.status === 204) return undefined as T;
  return response.json();
}

export function useResource<T>(path: string | null, base = API) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(Boolean(path));
  const [revision, setRevision] = useState(0);
  const currentPath = useRef("");
  const reload = useCallback(() => setRevision(v => v + 1), []);
  useEffect(() => {
    let active = true;
    const key = base + (path ?? "");
    if (currentPath.current !== key || !path || !registryPath.test(path)) setData(undefined);
    currentPath.current = key;
    setError(""); setBusy(Boolean(path));
    if (path) call<T>(path, "GET", undefined, base).then(result => { if (active) setData(result); })
      .catch(e => { if (active) setError(e.message); }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [path, revision, base]);
  useEffect(() => {
    if (base !== API || !path || !registryPath.test(path)) return;
    const onStorage = (event: StorageEvent) => { if (event.key === registryChange) reload(); };
    window.addEventListener(registryChange, reload);
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", reload);
    return () => {
      window.removeEventListener(registryChange, reload);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", reload);
    };
  }, [path, base, reload]);
  return { data, error, busy, reload };
}
