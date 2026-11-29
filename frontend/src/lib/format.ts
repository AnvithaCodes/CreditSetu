/**
 * Locale-aware formatting for the applicant pages: Indian digit grouping (1,23,456) in every
 * language, and dates spelled in the page's language (Latin digits, so figures read the same
 * as everywhere else in the product).
 */
import { languageTag } from "../i18n";

/** "hi" -> "hi-IN-u-nu-latn"; Hinglish (hi-Latn) reads English month names. */
function intlLocale(lang: string): string {
  if (lang === "hing" || lang === "en") return "en-IN";
  return `${languageTag(lang)}-IN-u-nu-latn`;
}

/** 123456.7 -> "1,23,457" (Indian grouping, whole numbers unless `digits`). */
export function formatIndian(value: number, digits = 0): string {
  if (!Number.isFinite(value)) return "—";
  return value.toLocaleString("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** 55000 -> "₹55,000"; 1234567 -> "₹12,34,567". */
export function formatRupees(value: number): string {
  return `₹${formatIndian(value)}`;
}

/** "12 Nov 2026" in the page language. */
export function formatDay(value: string | Date, lang: string): string {
  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat(intlLocale(lang), { day: "numeric", month: "short", year: "numeric" }).format(date);
}

/** "12 Nov, 9:51 pm" in the page language. */
export function formatDayTime(value: string | Date, lang: string): string {
  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat(intlLocale(lang), {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

/** Retention in words-ready parts: 730 -> {n: 2, unit: "years"}; 90 -> {n: 3, unit: "months"}. */
export function retention(days: number): { n: number; unit: "years" | "months" | "days" } {
  if (days >= 365 && days % 365 < 31) return { n: Math.round(days / 365), unit: "years" };
  if (days >= 30) return { n: Math.round(days / 30), unit: "months" };
  return { n: days, unit: "days" };
}
