import { expect, test, type Page, type Request } from "@playwright/test";
import { DOC } from "./fixture-api";
import { lookup } from "../../src/demo/offlineFixtures";

/**
 * The Android app's web bundle (VITE_NATIVE=1, `vite build --mode native`) on a phone-sized
 * screen, for the staff roles that used to be web-only: the loan officer and the researcher.
 *
 * The "native-mobile" project (playwright.config.ts) serves that build with its API at
 * NATIVE_API, an HTTPS origin that does not exist; this spec answers it from the recorded demo
 * fixtures. So it checks what the app does in token mode: sign-in through POST /api/auth/token,
 * then `Authorization: Bearer` on every call, never a cookie, and the Platform workflow socket
 * offered the bearer subprotocol.
 */

export const NATIVE_API = "https://api.e2e.invalid";
const ACCESS = "e2e-access-token";

interface Calls {
  requests: Request[];
  tokenGrants: Array<Record<string, unknown>>;
}

async function serveApi(page: Page, persona: string): Promise<Calls> {
  const calls: Calls = { requests: [], tokenGrants: [] };
  const account = DOC.responses[`GET /api/auth/me#${persona}`];
  await page.route(`${NATIVE_API}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = `${url.pathname}${url.search}`;
    calls.requests.push(request);
    if (url.pathname === "/api/health") return route.fulfill({ json: { status: "healthy", demo: { mode: true, read_only: true } } });
    if (url.pathname === "/api/auth/token") {
      calls.tokenGrants.push(request.postDataJSON() as Record<string, unknown>);
      return route.fulfill({ json: { access_token: ACCESS, refresh_token: "e2e-refresh-token", expires_in: 900, user: account } });
    }
    if (url.pathname === "/api/auth/token/revoke") return route.fulfill({ status: 204, body: "" });
    if (url.pathname === "/api/auth/me") return route.fulfill({ json: account });
    if (url.pathname === "/api/ledger/export.jsonl") return route.fulfill({ contentType: "application/x-ndjson", body: '{"seq":1}\n' });
    const answer = lookup(DOC, request.method(), path, request.postData(), persona);
    if (answer === null) return route.fulfill({ status: 503, json: { detail: `no fixture for ${request.method()} ${path}` } });
    return route.fulfill({ json: answer });
  });
  // The Platform workflow's live socket: the access token rides in Sec-WebSocket-Protocol
  // (["bearer", token]). Record what the app offers; the socket itself then fails to connect
  // (there is no server), which the page shows as "Reconnecting".
  await page.addInitScript(() => {
    const Native = window.WebSocket;
    const seen: string[][] = [];
    (window as unknown as { __wsProtocols: string[][] }).__wsProtocols = seen;
    window.WebSocket = class extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        seen.push(protocols === undefined ? [] : ([] as string[]).concat(protocols));
        super(url, protocols);
      }
    } as typeof WebSocket;
  });
  return calls;
}

/** Every API call after sign-in (the public, unauthenticated summaries aside) carried the bearer token and no cookie. */
function expectBearerOnly(calls: Calls) {
  const signedIn = calls.requests.filter((r) => !/\/api\/(health|auth\/token|public\/)/.test(new URL(r.url()).pathname));
  expect(signedIn.length).toBeGreaterThan(0);
  for (const r of signedIn) {
    const h = r.headers();
    expect(h.authorization, `${r.method()} ${r.url()}`).toBe(`Bearer ${ACCESS}`);
    expect(h.cookie, `${r.method()} ${r.url()}`).toBeUndefined();
  }
}

async function noHorizontalOverflow(page: Page) {
  const widths = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  expect(widths[0], "page scrolls sideways").toBeLessThanOrEqual(widths[1] + 1);
}

async function signInAsDemo(page: Page, name: RegExp, home: RegExp) {
  await page.goto("/staff?demo=1");
  await page.getByRole("button", { name }).click();
  await expect(page).toHaveURL(home);
}

/** Opens the menu drawer, checks it fills the screen, then closes it the way Back does. */
async function drawerLinks(page: Page): Promise<string[]> {
  await page.getByRole("button", { name: "Open menu" }).click();
  const drawer = page.locator(".cs-drawer");
  await expect(drawer).toBeVisible();
  const box = await drawer.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box!.y).toBeLessThanOrEqual(0.5);
  expect(box!.y + box!.height).toBeGreaterThanOrEqual(viewport.height - 0.5);
  const links = await drawer.locator("a[href]").evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""));
  // Hardware Back (src/native/NativeBridge.tsx closeTopOverlay) sends Escape to the top overlay.
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  return links;
}

test.describe("Android app, phone screen", () => {
  test("officer: token sign-in, every menu page, bearer-only API calls", async ({ page }) => {
    const calls = await serveApi(page, "rohan");
    await signInAsDemo(page, /Rohan Iyer/, /\/officer\/overview$/);
    expect(calls.tokenGrants[0]).toMatchObject({ grant_type: "demo", persona: "rohan" });

    const links = await drawerLinks(page);
    expect(links).toEqual(expect.arrayContaining(["/officer/overview", "/officer/queue", "/command-centre", "/cohorts", "/observatory", "/officer/audit", "/regulatory"]));

    for (const path of ["/officer/queue", "/command-centre", "/registry", "/cohorts", "/portfolio", "/observatory", "/officer/audit"]) {
      await page.goto(path);
      await expect(page.locator("main h1").first()).toBeVisible();
      await expect(page.getByText(/something went wrong|page not found/i)).toHaveCount(0);
      await noHorizontalOverflow(page);
    }

    // The ledger export is fetched with the bearer token (a plain link would not carry it), then
    // saved: a download here, the Android share sheet in the app (src/lib/nativeDownloads.ts).
    await page.goto("/officer/audit");
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export every chain (JSONL)" }).click();
    expect((await download).suggestedFilename()).toMatch(/^creditsetu-ledger-all-\d{4}-\d{2}-\d{2}\.jsonl$/);
    expect(calls.requests.some((r) => new URL(r.url()).pathname === "/api/ledger/export.jsonl")).toBe(true);

    await page.goto("/workflow");
    await expect(page.getByRole("heading", { name: "Credit workflow" })).toBeVisible();
    const offered = () => page.evaluate(() => (window as unknown as { __wsProtocols: string[][] }).__wsProtocols);
    await expect.poll(async () => (await offered()).length).toBeGreaterThan(0);
    expect((await offered())[0]).toEqual(["bearer", ACCESS]);
    await noHorizontalOverflow(page);

    expectBearerOnly(calls);
  });

  test("researcher: token sign-in, research pages and the data explorer", async ({ page }) => {
    const calls = await serveApi(page, "meera");
    await signInAsDemo(page, /Dr\. Meera Nair/, /\/research\/model$/);
    expect(calls.tokenGrants[0]).toMatchObject({ grant_type: "demo", persona: "meera" });

    const links = await drawerLinks(page);
    expect(links).toEqual(expect.arrayContaining(["/research/model", "/observatory", "/research/fairness", "/research/claims", "/research/audit", "/admin"]));

    for (const path of ["/research/fairness", "/research/claims", "/research/audit", "/observatory", "/admin", "/model-lab"]) {
      await page.goto(path);
      await expect(page.locator("main h1").first()).toBeVisible();
      await expect(page.getByText(/something went wrong|page not found|the server did not answer/i)).toHaveCount(0);
      await noHorizontalOverflow(page);
    }

    expectBearerOnly(calls);
  });

  test("the top bar fits a 360px phone and the theme switch is in Accessibility", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await serveApi(page, "rohan");
    await signInAsDemo(page, /Rohan Iyer/, /\/officer\/overview$/);
    await expect(page.getByRole("button", { name: "Open menu" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Accessibility" })).toBeVisible();

    const controls = page.locator(".cs-workspace__topbar").locator(".cs-workspace__menu-btn, .cs-workspace__cmd button, .cs-workspace__actions > *");
    const boxes = (await controls.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()))).filter((b) => b.width > 0);
    expect(boxes.length).toBeGreaterThanOrEqual(5);
    for (const b of boxes) expect(b.right).toBeLessThanOrEqual(360);
    for (let i = 1; i < boxes.length; i++) expect(boxes[i].left).toBeGreaterThanOrEqual(boxes[i - 1].right - 1);

    const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
    const before = await theme();
    await page.getByRole("button", { name: "Accessibility" }).click();
    await page.getByRole("button", { name: before === "night" ? "Day" : "Night", exact: true }).click();
    await expect.poll(theme).not.toBe(before);
    // The browser-chrome colour follows the theme's --bg token.
    const meta = await page.evaluate(() => document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content);
    const bg = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--bg").trim());
    expect(meta).toBe(bg);
  });

  test("on the bundled demo data the badge docks in the strip and hides behind the drawer", async ({ page }) => {
    await page.goto("/staff?demo=1&offline=1");
    await page.getByRole("button", { name: /Rohan Iyer/ }).click();
    await expect(page).toHaveURL(/\/officer\/overview/);
    await expect(page.locator(".cs-offline--docked")).toBeVisible();
    await expect(page.locator(".cs-offline--floating")).toBeHidden();

    await page.goto("/workflow?offline=1");
    await expect(page.getByText("Demo data · no live updates")).toBeVisible();
    await expect(page.getByText(/not in the offline demo data|the server did not answer/i)).toHaveCount(0);

    await page.getByRole("button", { name: "Open menu" }).click();
    const badge = page.locator(".cs-offline--docked");
    const coveredByDrawer = await badge.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !el.contains(top);
    });
    expect(coveredByDrawer).toBe(true);
    await page.keyboard.press("Escape");

    // Sign out Rohan before opening /staff?demo=1 for Dr. Meera Nair (otherwise StaffPage redirects back to /officer/overview).
    await page.getByRole("button", { name: /Rohan Iyer/i }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/staff/);

    // Researcher model page offline: no 503 toast for /api/research/comprehension, and the open user menu sits above the docked badge.
    await page.goto("/staff?demo=1&offline=1");
    await page.getByRole("button", { name: /Dr\. Meera Nair/ }).click();
    await expect(page).toHaveURL(/\/research\/model/);
    await expect(page.getByText("Model card")).toBeVisible();
    await expect(page.getByText(/the server did not answer|not in the offline demo data/i)).toHaveCount(0);

    await page.getByRole("button", { name: /Dr\. Meera Nair/i }).click();
    await expect(page.locator(".cs-menu")).toBeVisible();
    const coveredByMenu = await badge.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !el.contains(top);
    });
    expect(coveredByMenu).toBe(true);
  });
});
