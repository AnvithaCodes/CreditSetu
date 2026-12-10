import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, devices } from "@playwright/test";

// E2E_INTEGRATION=1 adds the "integration" project: the real FastAPI (scripts/e2e_server.py,
// a fresh seeded database) serving the built dashboard on :8019 -- no stubs. Needs Python
// with requirements.txt and a trained model (python -m src.cli train).
const INTEGRATION = process.env.E2E_INTEGRATION === "1";
const PYTHON =
  process.env.E2E_PYTHON ??
  (process.platform === "win32" && existsSync("../.venv/Scripts/python.exe") ? resolve("../.venv/Scripts/python.exe") : "python");
const previewServer = {
  // The PRODUCTION build under `vite preview`, not the dev server: the dev server
  // transforms modules on demand per page and, with parallel workers, page loads went
  // from ~1s to tens of seconds (spurious timeouts). The build is also what users get
  // (code-split LazyMotion, no dev-only overlay). Own port, so a running `vite dev` on
  // 5173 is never reused by accident.
  command: process.env.E2E_SKIP_BUILD === "1" ? "npx vite preview --port 4173 --strictPort" : "npm run build && npx vite preview --port 4173 --strictPort",
  // No /api proxy: the stubbed suite must never reach a real API (see vite.config.ts).
  env: { E2E_NO_PROXY: "1" },
  url: "http://localhost:4173",
  reuseExistingServer: !process.env.CI,
  timeout: 180_000,
};
// The Android app's web bundle (VITE_NATIVE=1) for the "native-mobile" project. Its API is an
// HTTPS origin that does not exist; tests/e2e/native-mobile.spec.ts answers it with page.route.
const nativeServer = {
  command:
    (process.env.E2E_SKIP_BUILD === "1" && existsSync("dist-native-e2e/index.html") ? "" : "npx vite build --mode native --outDir dist-native-e2e --emptyOutDir && ") +
    "npx vite preview --outDir dist-native-e2e --port 4175 --strictPort",
  env: { E2E_NO_PROXY: "1", VITE_API_BASE_URL: "https://api.e2e.invalid" },
  url: "http://localhost:4175",
  reuseExistingServer: !process.env.CI,
  timeout: 180_000,
};
const apiServer = {
  // Waits for the preview server (the build) before serving frontend/dist itself.
  command: `"${PYTHON}" ../scripts/e2e_server.py --port 8019 --wait-for http://localhost:4173`,
  url: "http://127.0.0.1:8019/api/health",
  reuseExistingServer: false,
  timeout: 420_000,
};

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  // CI runners have 2 cores: more workers only add timeouts. Locally E2E_WORKERS caps it too
  // (the full suite gets flaky on a loaded laptop at the default of half the cores).
  workers: process.env.CI ? 2 : process.env.E2E_WORKERS ? Number(process.env.E2E_WORKERS) : undefined,
  retries: 1,
  // Screenshot baselines are per platform (font rendering differs): `*-win32.png` for local
  // Windows runs and `*-linux.png` for CI (generated in the Playwright Linux image, refreshed
  // through the CI input `update_visual_baselines`). Other platforms skip pixel comparison;
  // size / overflow / placement assertions still run there.
  updateSnapshots: "missing",
  ignoreSnapshots: !["win32", "linux"].includes(process.platform),
  // PLAYWRIGHT_JSON_OUTPUT_NAME (CI, scripts/gen_tests_md.py) adds the JSON report TESTS.md is
  // generated from, next to the usual reporters.
  reporter: [
    ...(process.env.CI ? [["github"] as const] : [["list"] as const]),
    ["html", { open: "never" }] as const,
    ...(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME ? [["json"] as const] : []),
  ],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:4173",
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    // Motion off by default: no test waits on, or races, an entrance animation. Specs that test
    // motion itself opt back in with `test.use(MOTION_ON)` (tests/e2e/motion-helpers.ts).
    contextOptions: { reducedMotion: "reduce" },
  },
  projects: [
    { name: "chromium", testIgnore: /integration.spec.ts|native-mobile.spec.ts/, use: { ...devices["Desktop Chrome"] } },
    {
      name: "native-mobile",
      testMatch: /native-mobile.spec.ts/,
      use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 }, baseURL: "http://localhost:4175" },
    },
    ...(INTEGRATION
      ? [{ name: "integration", testMatch: /integration.spec.ts/, use: { ...devices["Desktop Chrome"], baseURL: "http://127.0.0.1:8019" } }]
      : []),
  ],
  webServer: process.env.E2E_BASE_URL ? undefined : INTEGRATION ? [previewServer, nativeServer, apiServer] : [previewServer, nativeServer],
});
