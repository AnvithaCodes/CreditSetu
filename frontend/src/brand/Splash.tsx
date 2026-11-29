import { useEffect, useState } from "react";
import { SetuMark } from "../design/logo";
import { AnimatePresence, m, MOTION, isMotionReduced, presets } from "../motion";
import { AuroraBackdrop } from "./AuroraBackdrop";

const SPLASH_KEY = "creditsetu-splash";
const WORD = "CreditSetu";

/**
 * Whether to play the launch splash: once per browser session, when the *app* opens (login or
 * a signed-in route), never on the public website ("/"), never under reduced motion. Browser
 * automation skips it unless the URL asks for it (`?splash=on`), so tests see the page itself.
 */
/** Browser automation sees pages without launch effects unless a test opts in
 *  (localStorage "creditsetu-launch-fx" = "on", or ?splash=on for the splash). */
export function launchEffectsAllowed(search = ""): boolean {
  if (typeof window === "undefined") return false;
  if (new URLSearchParams(search).get("splash") === "on") return true;
  try {
    if (localStorage.getItem("creditsetu-launch-fx") === "on") return true;
  } catch {
    /* ignore */
  }
  return !(navigator as Navigator & { webdriver?: boolean }).webdriver;
}

export function shouldShowSplash(pathname: string, search: string): boolean {
  if (typeof window === "undefined") return false;
  const forced = new URLSearchParams(search).get("splash") === "on";
  if (!forced) {
    if (pathname === "/" || isMotionReduced()) return false;
    if (!launchEffectsAllowed(search)) return false;
    try {
      if (sessionStorage.getItem(SPLASH_KEY)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Launch splash, all inside the hero budget (--motion-hero, 1.2s): the bridge tile scales in
 * with one glow ring, the wordmark rises letter by letter, the promise fades in, and the
 * splash dissolves. Transform and opacity only. Click, Escape or Enter skips it.
 */
export function Splash({ onDone }: { onDone: () => void }) {
  const [shown, setShown] = useState(true);

  useEffect(() => {
    try {
      sessionStorage.setItem(SPLASH_KEY, "1");
    } catch {
      /* storage unavailable: it simply plays again next time */
    }
    // Hold until the fade-out can finish exactly at the hero budget.
    const hold = window.setTimeout(() => setShown(false), MOTION.hero - MOTION.base - 150);
    const skip = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === "Enter") setShown(false);
    };
    window.addEventListener("keydown", skip);
    return () => {
      window.clearTimeout(hold);
      window.removeEventListener("keydown", skip);
    };
  }, []);

  const letter = (i: number) => ({
    initial: { opacity: 0, y: 10 },
    animate: { opacity: 1, y: 0 },
    transition: { delay: 0.2 + i * 0.03, duration: (MOTION.base - 30) / 1000, ease: presets.ease.out },
  });

  return (
    <AnimatePresence onExitComplete={onDone}>
      {shown ? (
        <m.div
          className="cs-splash"
          role="status"
          aria-label="CreditSetu is starting"
          data-splash="on"
          initial={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: MOTION.base / 1000, ease: presets.ease.out } }}
          onClick={() => setShown(false)}
        >
          <AuroraBackdrop />
          <div className="cs-splash__center">
            <div className="cs-splash__mark">
              <m.span
                className="cs-splash__ring"
                aria-hidden="true"
                initial={{ opacity: 0.6, scale: 0.8 }}
                animate={{ opacity: 0, scale: 1.7 }}
                transition={{ delay: 0.15, duration: (MOTION.hero - 500) / 1000, ease: presets.ease.out }}
              />
              <m.span
                initial={{ opacity: 0, scale: 0.6 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ duration: (MOTION.slow - 100) / 1000, ease: presets.ease.out }}
              >
                <SetuMark size={88} variant="dark" title="" />
              </m.span>
            </div>
            <p className="cs-splash__word" aria-hidden="true">
              {WORD.split("").map((ch, i) => (
                <m.span key={i} {...letter(i)}>
                  {ch}
                </m.span>
              ))}
            </p>
            <m.p
              className="cs-splash__promise"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ delay: 0.5, duration: (MOTION.base - 50) / 1000 }}
            >
              Credit decisions you can understand
            </m.p>
          </div>
        </m.div>
      ) : null}
    </AnimatePresence>
  );
}
