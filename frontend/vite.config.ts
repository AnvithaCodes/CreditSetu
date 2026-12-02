import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// In dev, the dashboard runs on :5173 and proxies /api to the FastAPI server on :8000.
// In production, FastAPI serves the built dashboard itself (frontend/dist).
// API_PROXY overrides the target when :8000 is taken (e.g. API_PROXY=http://127.0.0.1:8010).
const apiTarget = process.env.API_PROXY ?? "http://127.0.0.1:8000";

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

export default defineConfig({
  plugins: [react(), localeMeta()],
  server: { port: 5173, proxy: { "/api": apiTarget } },
  // `vite preview` serves the production build for the e2e suite (port 4173, same proxy).
  preview: { port: 4173, proxy: { "/api": apiTarget } },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: "./src/test/setup.ts",
    // Only tokens.css is processed (motion.test.ts reads it raw); all other CSS is skipped.
    css: { include: [/tokens\.css/] },
    include: ["src/**/*.test.{ts,tsx}"],
    exclude: ["tests/**", "node_modules/**"],
  },
});
