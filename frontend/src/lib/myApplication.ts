import type { ApplicantDetail, ModelCard } from "../api";

/**
 * The logged-in applicant's application, shared by /home and /result. /home fills it when it
 * loads; /result renders from it on its FIRST frame, which is what lets the gauge travel
 * between the two pages as a shared element (Framer Motion layoutId) instead of the result
 * page starting from a skeleton. Keyed by the signed-in account id, so another account never
 * sees it (and cleared on every sign-in and sign-out).
 * /result still revalidates from the API in the background.
 */
export interface MyApplication {
  detail: ApplicantDetail;
  card: ModelCard;
}

const cache = new Map<string, MyApplication>();

export function cachedApplication(identity: string | null): MyApplication | null {
  return identity ? (cache.get(identity) ?? null) : null;
}

export function cacheApplication(identity: string | null, value: MyApplication) {
  if (identity) cache.set(identity, value);
}

export function clearApplicationCache() {
  cache.clear();
}
