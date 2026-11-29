import type { ReactNode } from "react";

export type PictogramName =
  | "shop"
  | "phone-recharge"
  | "rupee"
  | "stock-boxes"
  | "calendar"
  | "shield"
  | "scale"
  | "document"
  | "language"
  | "speaker"
  | "microphone"
  | "bridge";

export const PICTOGRAMS: { name: PictogramName; label: string }[] = [
  { name: "shop", label: "Shop" },
  { name: "phone-recharge", label: "Phone recharge" },
  { name: "rupee", label: "Rupee" },
  { name: "stock-boxes", label: "Stock boxes" },
  { name: "calendar", label: "Calendar" },
  { name: "shield", label: "Shield" },
  { name: "scale", label: "Fairness" },
  { name: "document", label: "Document" },
  { name: "language", label: "Language" },
  { name: "speaker", label: "Speaker" },
  { name: "microphone", label: "Microphone" },
  { name: "bridge", label: "Bridge" },
];

const PATHS: Record<PictogramName, ReactNode> = {
  shop: (
    <>
      <path d="M4 9l1-4h14l1 4" />
      <path d="M3.5 9c0 1.2 1 2.2 2.2 2.2S8 10.2 8 9c0 1.2 1 2.2 2.2 2.2S12.4 10.2 12.4 9c0 1.2 1 2.2 2.2 2.2S16.8 10.2 16.8 9c0 1.2 1 2.2 2.2 2.2S21.5 10.2 21.5 9" />
      <path d="M5 11v9h14v-9" />
      <path d="M9 20v-5h6v5" />
    </>
  ),
  "phone-recharge": (
    <>
      <rect x="7" y="3" width="10" height="18" rx="2" />
      <path d="M10.5 18h3" />
      <path d="M12.5 6l-2 4h3l-2 4" />
    </>
  ),
  rupee: (
    <>
      <path d="M7 5h10" />
      <path d="M7 9h10" />
      <path d="M9 5c3.5 0 5 1.6 5 4s-1.5 4-5 4" />
      <path d="M9 13l7 7" />
    </>
  ),
  "stock-boxes": (
    <>
      <path d="M4 8l8-4 8 4-8 4-8-4Z" />
      <path d="M4 8v8l8 4 8-4V8" />
      <path d="M12 12v8" />
    </>
  ),
  calendar: (
    <>
      <rect x="4" y="5" width="16" height="15" rx="2" />
      <path d="M4 10h16" />
      <path d="M8 3v4M16 3v4" />
      <path d="M8 14h.01M12 14h.01M16 14h.01M8 17h.01M12 17h.01" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6l7-3Z" />
      <path d="M9 12l2 2 4-4" />
    </>
  ),
  scale: (
    <>
      <path d="M12 4v15" />
      <path d="M8 20h8" />
      <path d="M5 7h14" />
      <path d="M5 7l-2 5h4l-2-5Z" />
      <path d="M19 7l-2 5h4l-2-5Z" />
      <path d="M12 4l-7 3M12 4l7 3" />
    </>
  ),
  document: (
    <>
      <path d="M6 3h8l4 4v14H6V3Z" />
      <path d="M14 3v4h4" />
      <path d="M9 12h6M9 16h6" />
    </>
  ),
  language: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M4 12h16" />
      <path d="M12 4c2.5 2.3 4 5 4 8s-1.5 5.7-4 8c-2.5-2.3-4-5-4-8s1.5-5.7 4-8Z" />
    </>
  ),
  speaker: (
    <>
      <path d="M5 10v4h3l4 3V7l-4 3H5Z" />
      <path d="M16 9c1.5 1.5 1.5 4.5 0 6" />
      <path d="M18.5 6.5c3 3 3 8 0 11" />
    </>
  ),
  microphone: (
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M6 11a6 6 0 0 0 12 0" />
      <path d="M12 17v4M9 21h6" />
    </>
  ),
  bridge: (
    <>
      <path d="M3 18h18" />
      <path d="M5 18V9M19 18V9" />
      <path d="M5 13c3.5-6 10.5-6 14 0" />
      <path d="M8 18v-3M12 18v-4M16 18v-3" />
    </>
  ),
};

export interface PictogramProps {
  name: PictogramName;
  size?: number;
  /** When set, the icon is exposed as an image with this name. */
  title?: string;
  className?: string;
}

/** 12 line pictograms drawn in one 24px, 1.6px-stroke style. */
export function Pictogram({ name, size = 24, title, className = "" }: PictogramProps) {
  return (
    <svg
      className={["cs-pictogram-icon", className].filter(Boolean).join(" ")}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}
