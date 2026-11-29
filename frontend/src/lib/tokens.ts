/**
 * Opaque public tokens for applicant-facing URLs.
 * Numeric applicant IDs stay usable internally; anything an applicant sees
 * (links, QR codes, printed memos) uses a deterministic, reversible encoding
 * so sequential IDs never leak the queue size and links work on any device.
 *
 * Encoding: token = base36( (id * MUL) mod 2^32 ). Decoding multiplies by the
 * modular inverse of MUL. This is obfuscation, not security — real deployments
 * should issue server-side unguessable tokens.
 */

const MUL = 2654435761; // Knuth multiplicative hash (odd => invertible mod 2^32)
const INV = 244002641; // MUL^-1 mod 2^32
const MOD = 0x100000000;

function encode(id: number): string {
  // "a" prefix guarantees the token is never all-digits (avoids clashing with
  // the legacy numeric-id path in idForToken).
  return "a" + (Math.imul(id | 0, MUL) >>> 0).toString(36);
}

/** Stable opaque token for an applicant id. */
export function tokenFor(id: number): string {
  return encode(id);
}

/** Resolve a token (or legacy numeric id) back to an applicant id. */
export function idForToken(tokenOrId: string): number | null {
  const s = tokenOrId.trim();
  if (/^\d+$/.test(s)) return Number(s);
  if (!/^a[0-9a-z]{1,8}$/i.test(s)) return null;
  const body = s.slice(1);
  const n = parseInt(body, 36);
  if (!Number.isFinite(n) || n >= MOD) return null;
  const id = Math.imul(n | 0, INV) >>> 0;
  // Reject values that don't round-trip (garbage tokens can decode to junk).
  if (id === 0 || id > 1_000_000_000 || encode(id) !== s) return null;
  return id;
}
