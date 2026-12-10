/**
 * Token mode session store (the Android app).
 *
 * POST /api/auth/token returns a 15-minute access JWT and a single-use refresh token. Both are
 * kept in memory for requests (`Authorization: Bearer`), and persisted with
 * @aparajita/capacitor-secure-storage, which on Android encrypts them with a key held in the
 * Android Keystore -- so the session survives an app restart but is unreadable to other apps
 * and is never in WebView localStorage. In a browser (the VITE_NATIVE build previewed on a
 * desktop) the plugin's web fallback is used; that is for testing only.
 */
import { isNativeApp } from "./platform";

export interface TokenPair {
  access_token: string;
  refresh_token: string;
  /** Seconds the access token is valid for, from issue. */
  expires_in: number;
}

const KEY = "session";
const PREFIX = "creditsetu_";

let access: string | null = null;
let refresh: string | null = null;
let accessExpiresAt = 0;
let loaded: Promise<void> | null = null;

/* The plugin module, not the plugin: a Capacitor plugin is a proxy that throws on `.then`, so it
 * must never be the resolved value of a promise (an async function's return value). */
let pluginModule: Promise<typeof import("@aparajita/capacitor-secure-storage")> | null = null;
function storage() {
  pluginModule ??= import("@aparajita/capacitor-secure-storage").then(async (mod) => {
    await mod.SecureStorage.setKeyPrefix(PREFIX);
    return mod;
  });
  pluginModule.catch(() => (pluginModule = null));
  return pluginModule;
}

/** Read the persisted pair once (at start-up). Safe to call many times. */
export function loadTokens(): Promise<void> {
  loaded ??= (async () => {
    try {
      const raw = await (await storage()).SecureStorage.get(KEY, false, false);
      if (raw && typeof raw === "object") {
        const saved = raw as { access?: string; refresh?: string; exp?: number };
        access = typeof saved.access === "string" ? saved.access : null;
        refresh = typeof saved.refresh === "string" ? saved.refresh : null;
        accessExpiresAt = typeof saved.exp === "number" ? saved.exp : 0;
      }
    } catch {
      // No storage (or a corrupted entry): start signed out.
      access = refresh = null;
      accessExpiresAt = 0;
    }
  })();
  return loaded;
}

/** Remember a freshly issued pair (memory now, Keystore-backed storage in the background). */
export async function saveTokens(pair: TokenPair): Promise<void> {
  access = pair.access_token;
  refresh = pair.refresh_token;
  // Refresh a little early so a request never leaves with a token about to expire.
  accessExpiresAt = Date.now() + Math.max(0, pair.expires_in - 30) * 1000;
  try {
    await (await storage()).SecureStorage.set(KEY, { access, refresh, exp: accessExpiresAt }, false, false);
  } catch {
    /* memory only: the session ends with the app */
  }
}

export async function clearTokens(): Promise<void> {
  access = refresh = null;
  accessExpiresAt = 0;
  try {
    await (await storage()).SecureStorage.remove(KEY, false);
  } catch {
    /* nothing stored */
  }
}

export function accessToken(): string | null {
  return access;
}

export function refreshToken(): string | null {
  return refresh;
}

/** True when the access token is missing or (nearly) expired. */
export function accessExpired(): boolean {
  return !access || Date.now() >= accessExpiresAt;
}

/** For diagnostics only: whether the pair is held by the Keystore-backed plugin. */
export function keystoreBacked(): boolean {
  return isNativeApp();
}
