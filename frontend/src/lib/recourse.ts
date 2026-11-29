import { formatFeature, type RecourseChange } from "../api";

/**
 * One recourse sentence with the plain feature label and the numbers in
 * brackets: `Route more sales through digital payments: Transaction frequency
 * (3/mo → 15/mo).`
 *
 * Rows stored before the template changed still read "from 3 to 15", so the
 * display normalises both shapes instead of trusting `plain_text` verbatim.
 */
export function recourseText(change: RecourseChange): string {
  const numbers = `(${formatFeature(change.feature, change.current)} → ${formatFeature(
    change.feature,
    change.suggested,
  )})`;
  const label = change.label || change.feature;
  const text = change.plain_text?.trim() ?? "";
  if (!text) return `${label} ${numbers}.`;

  // New rows already carry the label; leave their sentence untouched.
  if (text.includes(label)) return text;

  // Old rows: "<action>: from <x> to <y>." → "<action>: <label> (<x> → <y>)."
  const action = text.split(":")[0]?.trim();
  return action ? `${action}: ${label} ${numbers}.` : `${label} ${numbers}.`;
}
