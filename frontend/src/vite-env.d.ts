/// <reference types="vite/client" />

declare module "virtual:locale-meta" {
  const meta: Record<string, { translation_reviewed?: string } | null>;
  export default meta;
}

interface ImportMetaEnv {
  /** "1" for the Android (Capacitor) build. */
  readonly VITE_NATIVE?: string;
  /** HTTPS origin of the deployed API, used by the Android build (no trailing slash). */
  readonly VITE_API_BASE_URL?: string;
}
