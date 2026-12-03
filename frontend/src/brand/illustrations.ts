/**
 * Every illustration the interface shows, by slot. Files live in public/illustrations/ (served as
 * /illustrations/…, never hot-linked) and are logged in assets/LICENSES.md.
 *
 * Swapping art needs no code change: put the new file at the SAME path in the SAME format
 * (WebP for pictures, at most 150 KB; SVG for the logo and the arch). The slot's `width` /
 * `height` set the box the image is drawn into (object-fit: contain), so a file with a
 * different pixel size cannot shift the layout. `src/brand/illustrations.test.ts` checks every
 * file exists, matches its format and stays under the size cap.
 */
export interface Illustration {
  /** Public URL, under /illustrations/. */
  src: string;
  /** The slot's box in CSS pixels at its largest (sets the aspect ratio; no layout shift). */
  width: number;
  height: number;
  /** Accessible text; "" for decoration (the slot is then aria-hidden). */
  alt: string;
}

const pic = (src: string, width: number, height: number, alt = ""): Illustration => ({
  src: `/illustrations/${src}`,
  width,
  height,
  alt,
});

/** The landing hero scene, back to front. Each layer moves at its own depth for the parallax. */
export const HERO_LAYERS = {
  sky: { ...pic("hero/sky.webp", 1200, 720), depth: 0 },
  skyline: { ...pic("hero/skyline.webp", 1200, 290), depth: 0.12 },
  arch: { ...pic("hero/arch.svg", 1000, 520), depth: 0.2 },
  artisan: { ...pic("hero/artisan.webp", 360, 300), depth: 0.28 },
  kirana: { ...pic("hero/kirana.webp", 520, 440), depth: 0.34 },
  shopkeeper: { ...pic("hero/shopkeeper.webp", 240, 440), depth: 0.44 },
  foreground: { ...pic("hero/foreground.webp", 1200, 160), depth: 0.08 },
} as const;

export type RoleKey = "applicant" | "officer" | "researcher" | "admin" | "supervisor" | "compliance";

export const ROLE_ICONS: Record<RoleKey, Illustration> = {
  applicant: pic("roles/applicant.webp", 160, 160),
  officer: pic("roles/officer.webp", 160, 160),
  researcher: pic("roles/researcher.webp", 160, 160),
  admin: pic("roles/admin.webp", 160, 160),
  supervisor: pic("roles/supervisor.webp", 160, 160),
  compliance: pic("roles/compliance.webp", 160, 160),
};

export const ILLUSTRATIONS = {
  logo: pic("logo.svg", 48, 48, "CreditSetu"),
  copilotMascot: pic("copilot-mascot.webp", 320, 320),
  passportBooklet: pic("passport-booklet.webp", 360, 440),
  shieldCheck: pic("shield-check.webp", 320, 320),
  stairsImprove: pic("stairs-improve.webp", 360, 300),
  indiaNodes: pic("india-nodes.webp", 480, 520),
  skylineNight: pic("skyline-night.webp", 1200, 260),
  emptyNoData: pic("empty/no-data.webp", 320, 240),
  emptyNoResults: pic("empty/no-results.webp", 320, 240),
  emptyOffline: pic("empty/offline.webp", 320, 240),
  emptyError: pic("empty/error.webp", 320, 240),
} as const;

/** Every file the manifest names (the test walks this). */
export function allIllustrations(): Illustration[] {
  return [...Object.values(HERO_LAYERS), ...Object.values(ROLE_ICONS), ...Object.values(ILLUSTRATIONS)];
}
