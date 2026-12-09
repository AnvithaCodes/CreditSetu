import { expect, type Page } from "@playwright/test";

/**
 * Wait until the page's motion has finished: no crossfaded view or page is still leaving,
 * every chart has reported settled, the browser reports no running animations (CSS
 * transitions/animations and Framer's accelerated opacity), and no element still carries a
 * mid-flight inline transform (Framer drives x / y on requestAnimationFrame, which never
 * shows up in getAnimations()).
 * Use it before measuring geometry, taking screenshots or running axe with motion ON --
 * a half-faded element has a lower contrast than the settled UI.
 */
/**
 * The config runs every test with prefers-reduced-motion: reduce. A spec (or describe block)
 * that tests motion itself opts back in with `test.use(MOTION_ON)`.
 */
export const MOTION_ON = { contextOptions: { reducedMotion: "no-preference" as const } };

export async function motionSettled(page: Page, timeout = 10_000) {
  await expect(page.locator('[data-leaving="true"]')).toHaveCount(0, { timeout });
  await expect(page.locator('[data-chart-settled="false"]')).toHaveCount(0, { timeout });
  await page.waitForFunction(
    () =>
      document
        .getAnimations()
        .filter((a) => a.playState === "running")
        // infinite ambient loops never "finish": the skeleton shimmer, the aurora light, the
        // passport card's float and the greeting's voice wave
        .filter(
          (a) =>
            !(a.effect as KeyframeEffect | null)?.target?.closest?.(
              ".cs-skeleton, .cs-aurora, .cs-passport-card__float, .cs-voicewave",
            ),
        ).length === 0 &&
      Array.from(document.querySelectorAll<HTMLElement>("[style*='transform']")).every((el) => {
        const t = el.style.transform;
        return !t || t === "none" || /^(translateY\(0px\)|translateX\(0px\)|scale\(1\))$/.test(t) ||
          // the passport card's pointer tilt is a resting rotate(0) (ambient, not an entrance)
          // the people map's "you" dot and the what-if range are *placed* by transform at rest,
          // and the officer console's live bars are sized by scaleX / scaleY at rest (their
          // transitions still show up in getAnimations above while they move)
          el.closest(".cs-bandgauge, .cs-chart-reveal, .cs-goal, .cs-ladder, .cs-wizard__progress, .cs-passport-card__float, .cs-peoplemap__me, .cs-gapbridge__whatif, .cs-livehist, .cs-ageing, .cs-fdiff, .cs-scrub, .cs-drift, .cs-gapbars, .cs-mitig");
      }),
    undefined,
    { timeout },
  );
}

/**
 * Element screenshot with a STABLE size. Playwright's locator.toHaveScreenshot sizes the
 * image from the element's on-screen box, which rounds differently when the element sits at
 * a fractional position -- baselines flipped between e.g. 229 and 230px high from run to run
 * and failed on size alone. Here the clip's width/height come from the element's layout size
 * (rounded once, identical every run) and only the origin is snapped; sub-pixel shifts of the
 * content then fall inside the pixel tolerance.
 */
export async function expectElementShot(
  locator: import("@playwright/test").Locator,
  name: string,
  maxDiffPixelRatio = 0.02,
) {
  await locator.scrollIntoViewIfNeeded();
  // Capture only once the element's box holds still across two reads: measuring while the
  // layout around it was still settling clipped it a pixel or two off (270 px instead of 272).
  const geometry = () =>
    locator.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: (el as HTMLElement).offsetWidth, h: (el as HTMLElement).offsetHeight };
    });
  let last = "";
  await expect
    .poll(async () => {
      const now = JSON.stringify(await geometry());
      const steady = now === last;
      last = now;
      return steady;
    })
    .toBe(true);
  const box = JSON.parse(last) as { x: number; y: number; w: number; h: number };
  const shot = await locator.page().screenshot({
    clip: { x: Math.floor(box.x), y: Math.floor(box.y), width: box.w, height: box.h },
    animations: "disabled",
  });
  expect(shot).toMatchSnapshot(name, { maxDiffPixelRatio });
}

/**
 * Let the page render `count` more frames. Use it in place of a fixed sleep when asserting
 * that something does NOT change: anything a frame-driven effect would move has had its frames.
 */
export async function nextFrames(page: Page, count = 2) {
  await page.evaluate(
    (n) =>
      new Promise<void>((resolve) => {
        const step = (left: number) => (left <= 0 ? resolve() : requestAnimationFrame(() => step(left - 1)));
        step(n);
      }),
    count,
  );
}

/**
 * Stop page time (after `page.clock.install()`): no timer or animation frame runs until the
 * test moves the clock with `page.clock.runFor(ms)`. For UI that steps on a timer, so each
 * step can be asserted however slow the runner is.
 */
export async function freezePageTime(page: Page) {
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
}
