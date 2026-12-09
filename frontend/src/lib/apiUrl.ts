import { NATIVE_BUILD, tokenMode } from "./platform";
import { accessToken } from "./tokenStore";

/**
 * Where the API lives.
 *
 * The web app is served by the API itself (or the Vite proxy), so it calls relative /api paths
 * on its own origin. The Android app's pages come from https://localhost inside the APK, so it
 * calls the deployed HTTPS backend named at build time by VITE_API_BASE_URL. Cleartext http://
 * is refused by the app's network security config, so the default is the HTTPS public demo.
 */
const DEFAULT_NATIVE_API = "https://creditsetu-demo.onrender.com";

export const API_BASE: string = NATIVE_BUILD
  ? (import.meta.env.VITE_API_BASE_URL || DEFAULT_NATIVE_API).replace(/\/+$/, "")
  : "";

export function apiUrl(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `${API_BASE}${normalized}`;
}

export function apiWebSocketUrl(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  if (API_BASE) return `${API_BASE.replace(/^http/, "ws")}${normalized}`;
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${location.host}${normalized}`;
}

/**
 * Cookie mode for API requests. The web app calls its own origin, so "same-origin" sends the
 * session cookies there and nowhere else. Token mode (the app) never uses cookies: "omit".
 */
export function apiCredentials(): RequestCredentials {
  return tokenMode() ? "omit" : "same-origin";
}

/** `Authorization: Bearer <access token>` in token mode; nothing in cookie mode. */
export function authHeaders(): Record<string, string> {
  if (!tokenMode()) return {};
  const token = accessToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** RequestInit for a raw fetch() to the API: credentials plus the bearer header, merged. */
export function apiInit(init: RequestInit = {}): RequestInit {
  const headers = new Headers(init.headers ?? undefined);
  for (const [name, value] of Object.entries(authHeaders())) if (!headers.has(name)) headers.set(name, value);
  return { ...init, credentials: apiCredentials(), headers };
}

/**
 * The public website's origin, for links meant for other people (the passport's verify link,
 * its QR code). In the Android app window.location.origin is https://localhost, which means
 * nothing on another phone, so the app uses the deployed site: VITE_PUBLIC_DEMO_URL, else the
 * API host (the backend serves the web app too).
 */
export function publicWebOrigin(): string {
  const configured = (import.meta.env.VITE_PUBLIC_DEMO_URL as string | undefined)?.replace(/\/+$/, "");
  if (NATIVE_BUILD) return configured || API_BASE;
  return typeof window !== "undefined" && window.location?.origin ? window.location.origin : configured || "";
}
