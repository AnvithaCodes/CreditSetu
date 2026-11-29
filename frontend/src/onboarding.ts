/** First-run state for the applicant onboarding wizard. */

const KEY = "creditsetu-onboarded";

export function hasOnboarded(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function markOnboarded(): void {
  try {
    localStorage.setItem(KEY, "1");
  } catch {
    /* storage can be unavailable in private mode */
  }
}
