/**
 * Applications are named in URLs by opaque public ids (ULIDs: 26 Crockford base32
 * characters), never by sequential database ids. A `?case=` / `?a=` value that is not one is
 * ignored rather than sent to the API.
 */
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export function isApplicantId(value: string | null | undefined): value is string {
  return typeof value === "string" && ULID.test(value);
}

export function parseApplicantId(value: string | null | undefined): string | null {
  return isApplicantId(value) ? value : null;
}

/** A short, readable handle for an application without a reference: the last six characters
 *  of its public id (the random part of a ULID). A label, not an identifier -- links and API
 *  calls always use the full id. */
export function shortId(id: string | number | null | undefined): string {
  const text = String(id ?? "");
  return text.length > 6 ? text.slice(-6) : text;
}

/** "DEMO-DASH", or "Case #Q69G5F" when there is no reference. */
export function caseLabel(reference: string | null | undefined, id: string | number | null | undefined, prefix = "Case "): string {
  return reference ?? `${prefix}#${shortId(id)}`;
}
