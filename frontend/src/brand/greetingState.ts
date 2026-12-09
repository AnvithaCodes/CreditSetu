/* The sign-in greeting's request flag and voice preference, apart from the overlay (Greeting.tsx),
 * which loads only when a greeting is shown. */

export const GREET_KEY = "creditsetu-greet";
export const GREET_VOICE_KEY = "creditsetu-greet-voice";

/** Ask for a greeting on the next screen (set by the role picker as it signs in). */
export function requestGreeting(): void {
  try {
    sessionStorage.setItem(GREET_KEY, "1");
  } catch {
    /* no storage: no greeting, nothing breaks */
  }
}

/** Take the pending greeting request, if any (one greeting per sign-in). */
export function takeGreeting(): boolean {
  try {
    const pending = sessionStorage.getItem(GREET_KEY) === "1";
    sessionStorage.removeItem(GREET_KEY);
    return pending;
  } catch {
    return false;
  }
}

/** Spoken greeting is on unless the person switched it off on the role picker. */
export function greetingVoiceOn(): boolean {
  try {
    return localStorage.getItem(GREET_VOICE_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setGreetingVoice(on: boolean): void {
  try {
    localStorage.setItem(GREET_VOICE_KEY, on ? "on" : "off");
  } catch {
    /* ignore */
  }
}

/** "Dr. Meera Nair" -> "Meera": greet by first name. */
export function firstName(name: string): string {
  return name.replace(/^(Dr|Mr|Ms|Mrs|Prof)\.?\s+/i, "").split(/\s+/)[0] || name;
}

/** Morning before 12, afternoon before 17, evening after. */
export function partOfDay(date = new Date()): "morning" | "afternoon" | "evening" {
  const h = date.getHours();
  return h < 12 ? "morning" : h < 17 ? "afternoon" : "evening";
}
