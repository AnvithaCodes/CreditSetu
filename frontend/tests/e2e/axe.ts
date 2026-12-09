import Base from "@axe-core/playwright";
import type { Page } from "@playwright/test";

/**
 * AxeBuilder for these specs. It runs in legacy mode: axe.run() inside the page under test.
 * The default mode runs axe.runPartial() in every frame, then axe.finishRun() in a blank page
 * it opens for that purpose. Opening a page takes 15 to 30 s on a loaded 2-core runner, and the
 * open-state tests scan twice, so those tests ran out their 60 s budget
 * ("browserContext.newPage: Test timeout"). The app has no cross-origin frames, the only thing
 * legacy mode does not scan.
 */
export default class AxeBuilder extends Base {
  constructor(options: { page: Page }) {
    super(options);
    this.setLegacyMode(true);
  }
}
