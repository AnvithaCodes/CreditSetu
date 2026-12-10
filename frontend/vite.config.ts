import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { visualizer } from "rollup-plugin-visualizer";

// In dev, the dashboard runs on :5173 and proxies /api to the FastAPI server on :8000.
// In production, FastAPI serves the built dashboard itself (frontend/dist).
// API_PROXY overrides the target when :8000 is taken (e.g. API_PROXY=http://127.0.0.1:8010).
const apiTarget = process.env.API_PROXY ?? "http://127.0.0.1:8000";

// `npm run build:native` (vite --mode native, which loads .env.native: VITE_NATIVE=1) or
// VITE_NATIVE=1 in the environment: the Android app. ./AppRoot becomes AppNative.tsx: every
// role's routes (src/appRoutes.tsx, lazy per page), opening on sign-in instead of the landing
// page, with bearer-token auth and the Android glue (src/native/NativeBridge.tsx).
const isNative = (mode: string) => mode === "native" || process.env.VITE_NATIVE === "1";

/**
 * `virtual:locale-meta`: each locale file's `meta` block only ({ en: {...}, ta: {...} }), read
 * at build time. The locale files stay the single source of truth for the translation-review
 * marker, while their strings stay in per-language lazy chunks (src/i18n.ts).
 */
function localeMeta(): Plugin {
  const id = "virtual:locale-meta";
  const dir = resolve(__dirname, "src/locales");
  return {
    name: "creditsetu-locale-meta",
    resolveId: (source) => (source === id ? "\0" + id : null),
    load(source) {
      if (source !== "\0" + id) return null;
      const meta: Record<string, unknown> = {};
      for (const file of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
        this.addWatchFile(join(dir, file));
        meta[file.replace(/\.json$/, "")] = JSON.parse(readFileSync(join(dir, file), "utf8")).meta ?? null;
      }
      return `export default ${JSON.stringify(meta)};`;
    },
  };
}

/**
 * Preload the two faces the first paint uses (the hero headline in Sora 700, body text in
 * Inter 400), so they usually arrive before the prerendered landing paints and the swap from
 * the metric-matched fallback moves nothing. Their names are hashed, so the tags are written
 * after the bundle exists.
 */
function preloadFonts(): Plugin {
  const wanted = [/^sora-latin-700-normal-.*\.woff2$/, /^inter-latin-400-normal-.*\.woff2$/];
  return {
    name: "creditsetu-preload-fonts",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        const files = Object.keys(ctx.bundle ?? {}).filter((file) => wanted.some((re) => re.test(file.split("/").pop() ?? "")));
        const tags = files.map((file) => `<link rel="preload" href="/${file}" as="font" type="font/woff2" crossorigin>`);
        return tags.length ? html.replace("</head>", `${tags.join("")}</head>`) : html;
      },
    },
  };
}

export default defineConfig(({ mode }) => {
  const native = isNative(mode);
  return {
  resolve: native ? { alias: [{ find: /^\.\/AppRoot$/, replacement: resolve(__dirname, "src/AppNative.tsx") }] } : {},
  build: native ? { outDir: "dist-native", emptyOutDir: true, sourcemap: false } : {},
  plugins: [
    react(),
    localeMeta(),
    preloadFonts(),
    // `ANALYZE=1 npm run build` writes dist/stats.html (treemap, gzip sizes) and stats.json.
    ...(process.env.ANALYZE
      ? [
          visualizer({ filename: "dist/stats.html", gzipSize: true, template: "treemap" }),
          visualizer({ filename: "dist/stats.json", gzipSize: true, template: "raw-data" }),
        ]
      : []),
  ],
  server: { port: 5173, proxy: { "/api": apiTarget } },
  // `vite preview` serves the production build for the e2e suite (port 4173). Playwright starts
  // it with E2E_NO_PROXY=1: every API call there is stubbed, and a request that slips past the
  // stubs (an EventSource reconnecting while its page closes) gets the preview server's
  // index.html, never a development API that happens to run on :8000.
  // (`{}`, not undefined: an unset preview.proxy falls back to server.proxy.)
  preview: { port: 4173, proxy: process.env.E2E_NO_PROXY === "1" ? {} : { "/api": apiTarget } },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: "./src/test/setup.ts",
    // Only tokens.css is processed (motion.test.ts reads it raw); all other CSS is skipped.
    css: { include: [/tokens\.css/] },
    include: ["src/**/*.test.{ts,tsx}"],
    exclude: ["tests/**", "node_modules/**"],
  },
};
});
